import { describe, expect, it, vi } from "vitest";
import { createStudioCloseSession, inspectStudioProcessIdentity, onceAsync, waitForStudioProcessExit, withinQaDeadline } from "../scripts/qa-package-lifecycle.mjs";

const studioExecutable = "C:\\Package\\Repo Photoshoot.exe";
const studioRow = { ProcessId: 711, ParentProcessId: 700, ExecutablePath: studioExecutable, CreationDate: "2026-10-29T05:51:41.622Z" };
const liveStudio = () => ({ pid: 711, exitCode: null as number | null, signalCode: null as string | null });

describe("direct Studio process identity", () => {
  it("binds exact live launch identity and rechecks it before close", () => {
    const launch = inspectStudioProcessIdentity({ child: liveStudio(), executable: studioExecutable, rows: [studioRow] });
    expect(launch).toMatchObject({ passed: true, classification: "matched", observed: studioRow, matchingPidCount: 1 });
    expect(inspectStudioProcessIdentity({
      child: liveStudio(), executable: studioExecutable, rows: [{ ...studioRow, ExecutablePath: "c:/package/Repo Photoshoot.exe" }], previous: launch.observed
    })).toMatchObject({ passed: true, classification: "matched", previous: studioRow });
  });

  it.each([
    ["missing PID", [], "pid-missing"],
    ["ambiguous PID", [studioRow, studioRow], "pid-ambiguous"],
    ["missing executable", [{ ...studioRow, ExecutablePath: null }], "executable-path-missing"],
    ["wrong executable", [{ ...studioRow, ExecutablePath: "C:\\Windows\\System32\\cmd.exe" }], "executable-mismatch"],
    ["path alias", [{ ...studioRow, ExecutablePath: "\\\\?\\C:\\Package\\Repo Photoshoot.exe" }], "executable-mismatch"],
    ["relative observed path", [{ ...studioRow, ExecutablePath: "Repo Photoshoot.exe" }], "executable-mismatch"],
    ["missing creation time", [{ ...studioRow, CreationDate: null }], "creation-time-missing"],
    ["blank creation time", [{ ...studioRow, CreationDate: " " }], "creation-time-missing"],
    ["missing parent", [{ ...studioRow, ParentProcessId: undefined }], "malformed"]
  ] as const)("refuses %s while retaining the safe observation", (_name, rows, classification) => {
    const result = inspectStudioProcessIdentity({ child: liveStudio(), executable: studioExecutable, rows: [...rows] });
    expect(result).toMatchObject({ passed: false, classification, expectedExecutable: studioExecutable, child: liveStudio() });
  });

  it("rejects PID reuse and changed ancestry against the original launch", () => {
    for (const changed of [
      { ...studioRow, CreationDate: "2026-10-29T05:52:41.622Z" },
      { ...studioRow, ProcessId: 712 }
    ]) {
      expect(inspectStudioProcessIdentity({ child: { ...liveStudio(), pid: changed.ProcessId }, executable: studioExecutable, rows: [changed], previous: studioRow }))
        .toMatchObject({ passed: false, classification: "pid-reused" });
    }
    expect(inspectStudioProcessIdentity({ child: liveStudio(), executable: studioExecutable, rows: [{ ...studioRow, ParentProcessId: 701 }], previous: studioRow }))
      .toMatchObject({ passed: false, classification: "parent-mismatch" });
  });

  it("rejects an unavailable child, unexpected natural exit and termination signal", () => {
    for (const child of [null, { ...liveStudio(), pid: 0 }]) {
      expect(inspectStudioProcessIdentity({ child, executable: studioExecutable, rows: [studioRow] }))
        .toMatchObject({ passed: false, classification: "child-unavailable" });
    }
    for (const child of [{ ...liveStudio(), exitCode: 0 }, { ...liveStudio(), signalCode: "SIGTERM" }]) {
      expect(inspectStudioProcessIdentity({ child, executable: studioExecutable, rows: [studioRow] }))
        .toMatchObject({ passed: false, classification: "unexpected-exit", child, observed: studioRow });
    }
  });

  it("rejects malformed identity evidence and never leaks extra census or child fields", () => {
    const child = { ...liveStudio(), authenticationToken: "private-value" };
    const row = { ...studioRow, CommandLine: "secret-command", Environment: "private-value" };
    const result = inspectStudioProcessIdentity({ child, executable: studioExecutable, rows: [row], previous: row });
    expect(result.passed).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/authenticationToken|private-value|CommandLine|secret-command|Environment/);
    for (const options of [undefined, { child, executable: "Repo Photoshoot.exe", rows: [row] },
      { child: { pid: 711 }, executable: studioExecutable, rows: [row] },
      { child, executable: studioExecutable, rows: [row], previous: { ...row, CreationDate: null } }]) {
      expect(inspectStudioProcessIdentity(options)).toMatchObject({ passed: false, classification: "malformed" });
    }
  });
});

describe("retained Studio close attempt", () => {
  it("writes pre-close failure evidence before throwing and cleanup reuses that same failure", async () => {
    const original = Object.assign(Error("message must not enter receipt"), { code: "STUDIO_PID_MISSING" });
    const prepare = vi.fn(async () => { throw original; });
    const requestClose = vi.fn(async () => undefined);
    const census = vi.fn(async () => []);
    const receipts: unknown[] = [];
    const session = createStudioCloseSession({ child: liveStudio(), prepare, requestClose, census,
      writeDiagnostic: async state => { receipts.push(structuredClone(state.observations)); } });
    await expect(session.close()).rejects.toBe(original);
    expect(receipts).toHaveLength(1);
    expect(session.state.observations[0]).toMatchObject({ classification: "STUDIO_PID_MISSING", closeInvocations: 0, remainingOwned: null, reusedPreparationFailure: false });
    await expect(session.close({ stage: "cleanup-studio-close" })).rejects.toBe(original);
    expect(session.state.observations[1]).toMatchObject({ stage: "cleanup-studio-close", reusedPreparationFailure: true, remainingOwned: null });
    expect(prepare).toHaveBeenCalledOnce();
    expect(census).not.toHaveBeenCalled();
    expect(requestClose).not.toHaveBeenCalled();
    expect(JSON.stringify(receipts)).not.toContain(original.message);
  });

  it("preserves the original failure when diagnostic persistence also fails", async () => {
    const original = Error("original identity failure");
    const session = createStudioCloseSession({ child: liveStudio(), prepare: async () => { throw original; },
      requestClose: async () => undefined, census: async () => [], writeDiagnostic: async () => { throw Error("disk unavailable"); } });
    await expect(session.close()).rejects.toBe(original);
    expect(session.state).toMatchObject({ prepareFailure: original, diagnosticWriteFailed: true, invocations: 0 });
  });

  it("sends one close while native exit succeeds independently of a pending transport promise", async () => {
    vi.useFakeTimers();
    try {
      const child = liveStudio();
      const requestClose = vi.fn(() => new Promise<void>(() => {}));
      const session = createStudioCloseSession({ child, prepare: async () => [studioRow], requestClose,
        census: async () => [], writeDiagnostic: async () => undefined });
      const first = session.close();
      const cleanup = session.close({ stage: "cleanup-studio-close" });
      await vi.advanceTimersByTimeAsync(150);
      child.exitCode = 0;
      await vi.advanceTimersByTimeAsync(150);
      await expect(first).resolves.toMatchObject({ passed: true, remainingOwned: 0, exitCode: 0 });
      await expect(cleanup).resolves.toMatchObject({ passed: true, remainingOwned: 0 });
      expect(requestClose).toHaveBeenCalledOnce();
      expect(session.state).toMatchObject({ invocations: 1, outcome: "pending", closeError: null });
    } finally { vi.useRealTimers(); }
  });

  it("records surviving descendants and retains rejected cleanup without another request", async () => {
    vi.useFakeTimers();
    try {
      const child = liveStudio();
      const renderer = { ...studioRow, ProcessId: 712, ParentProcessId: child.pid };
      const requestClose = vi.fn(async () => { child.exitCode = 0; });
      const session = createStudioCloseSession({ child, prepare: async () => [studioRow, renderer], requestClose,
        census: async () => [renderer], writeDiagnostic: async () => undefined });
      const first = expect(session.close({ timeoutMs: 300 })).rejects.toThrow(/QA_STEP_TIMEOUT/);
      await vi.advanceTimersByTimeAsync(300);
      await first;
      expect(session.state.observations[0]).toMatchObject({ ownedBefore: 2, remainingOwned: 1, closeInvocations: 1 });
      const cleanup = expect(session.close({ stage: "cleanup-studio-close", timeoutMs: 150 })).rejects.toThrow(/QA_STEP_TIMEOUT/);
      await vi.advanceTimersByTimeAsync(150);
      await cleanup;
      expect(requestClose).toHaveBeenCalledOnce();
      expect(session.state.observations[1]).toMatchObject({ stage: "cleanup-studio-close", remainingOwned: 1 });
    } finally { vi.useRealTimers(); }
  });

  it("retains close rejection and unknown census residue without hiding either", async () => {
    vi.useFakeTimers();
    try {
      const original = Error("close rejected");
      const requestClose = vi.fn(async () => { throw original; });
      const session = createStudioCloseSession({ child: liveStudio(), prepare: async () => [studioRow], requestClose,
        census: async () => { throw Error("CIM inaccessible"); }, writeDiagnostic: async () => undefined });
      const failure = expect(session.close()).rejects.toBe(original);
      await vi.advanceTimersByTimeAsync(150);
      await failure;
      await expect(session.close({ stage: "cleanup-studio-close" })).rejects.toBe(original);
      expect(requestClose).toHaveBeenCalledOnce();
      expect(session.state.observations).toHaveLength(2);
      expect(session.state.observations[0]).toMatchObject({ closeOutcome: "rejected", censusFailed: true, remainingOwned: null });
    } finally { vi.useRealTimers(); }
  });
});

describe("bounded package QA operations", () => {
  it("returns the result and clears the timer on a completed operation", async () => {
    vi.useFakeTimers();
    try {
      await expect(withinQaDeadline("quick-step", async () => "ok", 5000)).resolves.toBe("ok");
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("fails an indefinitely pending UI operation within its deadline", async () => {
    vi.useFakeTimers();
    try {
      const result = withinQaDeadline("visual-assets-click", () => new Promise(() => {}), 15000);
      const rejected = expect(result).rejects.toThrow(/QA_STEP_TIMEOUT: visual-assets-click exceeded 15000ms/);
      await vi.advanceTimersByTimeAsync(15000);
      await rejected;
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("joins a timed-out close rather than starting a second close", async () => {
    vi.useFakeTimers();
    try {
      let finish!: () => void;
      const ownerClose = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
      const close = onceAsync(ownerClose);
      const first = withinQaDeadline("studio-close", close, 15000);
      const firstFailure = expect(first).rejects.toThrow(/QA_STEP_TIMEOUT: studio-close exceeded 15000ms/);
      await vi.advanceTimersByTimeAsync(15000);
      await firstFailure;
      expect(ownerClose).toHaveBeenCalledOnce();

      const cleanupJoin = withinQaDeadline("cleanup-studio-close", close, 10000);
      expect(ownerClose).toHaveBeenCalledOnce();
      finish();
      await expect(cleanupJoin).resolves.toBeUndefined();
      await expect(close()).resolves.toBeUndefined();
      expect(ownerClose).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("retains close rejection rather than silently retrying", async () => {
    const ownerClose = vi.fn(async () => { throw new Error("close refused"); });
    const close = onceAsync(ownerClose);
    await expect(close()).rejects.toThrow("close refused");
    await expect(close()).rejects.toThrow("close refused");
    expect(ownerClose).toHaveBeenCalledOnce();
  });

  it("refuses an invalid single-flight operation", () => {
    expect(() => onceAsync(null as never)).toThrow(/Invalid single-flight QA operation/);
  });


  it("accepts natural zero-code exit when Playwright close stays pending", async () => {
    const child = { pid: 711, exitCode: null as number | null, signalCode: null as string | null };
    const owned = [{ ProcessId: 711, ExecutablePath: "C:\\Repo Photoshoot.exe" }];
    let elapsed = 0;
    const request = vi.fn(() => new Promise<void>(() => {}));
    const close = onceAsync(request);
    void close();
    const proof = await waitForStudioProcessExit({
      child, owned, census: async () => [], now: () => elapsed,
      sleep: async (ms: number) => { elapsed += ms; child.exitCode = 0; },
      timeoutMs: 1000, pollMs: 100
    });
    expect(proof).toMatchObject({ passed: true, processId: 711, exitCode: 0, remainingOwned: 0 });
    void close(); await Promise.resolve();
    expect(request).toHaveBeenCalledOnce();
  });

  it("rejects signal, nonzero exit code and Playwright rejection", async () => {
    const owned = [{ ProcessId: 712, ExecutablePath: "C:\\Repo Photoshoot.exe" }];
    for (const child of [
      { pid: 712, exitCode: 1, signalCode: null },
      { pid: 712, exitCode: null, signalCode: "SIGTERM" }
    ]) {
      await expect(waitForStudioProcessExit({ child, owned, census: async () => [] }))
        .rejects.toThrow(/STUDIO_EXIT_NOT_CLEAN/);
    }
    await expect(waitForStudioProcessExit({
      child: { pid: 712, exitCode: 0, signalCode: null },
      owned, census: async () => [], closeFailure: () => Error("close rejected")
    })).rejects.toThrow(/close rejected/);
  });

  it("fails when an owned renderer survives an exited Studio parent", async () => {
    const child = { pid: 713, exitCode: 0, signalCode: null };
    const owned = [
      { ProcessId: 713, ExecutablePath: "C:\\Repo Photoshoot.exe" },
      { ProcessId: 714, ParentProcessId: 713, ExecutablePath: "C:\\Repo Photoshoot.exe" }
    ];
    let elapsed = 0;
    await expect(waitForStudioProcessExit({
      child, owned, census: async () => [owned[1]], now: () => elapsed,
      sleep: async (ms: number) => { elapsed += ms; }, timeoutMs: 200, pollMs: 100
    })).rejects.toThrow(/QA_STEP_TIMEOUT: studio-close exceeded 200ms/);
  });

  it("cannot prove native exit when a surviving owned PID loses executable visibility", async () => {
    const child = { pid: 711, exitCode: 0, signalCode: null };
    let elapsed = 0;
    await expect(waitForStudioProcessExit({
      child, owned: [studioRow], census: async () => [{ ...studioRow, ExecutablePath: null }], now: () => elapsed,
      sleep: async (ms: number) => { elapsed += ms; }, timeoutMs: 200, pollMs: 100
    })).rejects.toThrow(/QA_STEP_TIMEOUT/);
  });

  it("refuses missing ownership and an exit arriving after deadline", async () => {
    const child = { pid: 715, exitCode: null as number | null, signalCode: null };
    const owned = [{ ProcessId: 715, ExecutablePath: "C:\\Repo Photoshoot.exe" }];
    await expect(waitForStudioProcessExit({ child, owned: [], census: async () => [] }))
      .rejects.toThrow(/Invalid owned Studio/);
    let elapsed = 0;
    await expect(waitForStudioProcessExit({
      child, owned, census: async () => [], now: () => elapsed,
      sleep: async (ms: number) => { elapsed += ms; if (elapsed > 300) child.exitCode = 0; },
      timeoutMs: 300, pollMs: 100
    })).rejects.toThrow(/QA_STEP_TIMEOUT/);
  });

  it("does not run a malformed operation", async () => {
    let invoked = false;
    await expect(withinQaDeadline("bad-timeout", () => { invoked = true; }, 0)).rejects.toThrow(/Invalid bounded QA operation/);
    expect(invoked).toBe(false);
  });
});
