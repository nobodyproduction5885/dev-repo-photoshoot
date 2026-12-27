import { describe, expect, it, vi } from "vitest";
import { createStudioCloseSession, waitForStudioProcessExit } from "../scripts/qa-package-lifecycle.mjs";
import type { StudioCloseDiagnostic } from "../scripts/qa-package-lifecycle.mjs";

const wrapperRow = { ProcessId: 800, ParentProcessId: 700,
  ExecutablePath: "C:\\Package\\Repo-Photoshoot-Portable.exe", CreationDate: "2026-10-30T16:30:00.1234560Z" };
const studioRow = { ProcessId: 801, ParentProcessId: 800,
  ExecutablePath: "C:\\Temp\\nsiTEST.tmp\\app\\Repo Photoshoot.exe", CreationDate: "2026-10-30T16:30:01.1234560Z" };
const rendererRow = { ...studioRow, ProcessId: 802, ParentProcessId: 801 };
const authorityRow = { ...studioRow, ProcessId: 803,
  ExecutablePath: "C:\\IsolatedHome\\portable-runtimes\\candidate\\Repo Photoshoot.exe" };
const liveProcess = (pid: number) => ({ pid, exitCode: null as number | null, signalCode: null as string | null });

function makeSession(options: {
  native: ReturnType<typeof liveProcess>;
  census?: () => Promise<typeof studioRow[]>;
  requestClose?: () => Promise<unknown>;
  exitFailure?: () => unknown;
}) {
  const diagnostics: StudioCloseDiagnostic[] = [];
  const requestClose = vi.fn(options.requestClose ?? (async () => undefined));
  const session = createStudioCloseSession({
    child: options.native, prepare: async () => [studioRow, rendererRow], requestClose,
    census: options.census ?? (async () => [authorityRow]),
    exitFailure: options.exitFailure,
    writeDiagnostic: async diagnostic => { diagnostics.push(structuredClone(diagnostic)); }
  });
  return { session, requestClose, diagnostics };
}

// These deterministic helper tests exercise two independent witnesses. They
// deliberately do not claim Windows handle acquisition or package acceptance.
describe("independent portable Studio and wrapper lifecycle", () => {
  it("keeps native Studio and wrapper exit proofs separate while authority remains alive", async () => {
    const native = { ...liveProcess(801), exitCode: 0 };
    const wrapper = { ...liveProcess(800), exitCode: 0 };
    const { session, requestClose } = makeSession({ native });
    const nativeProof = await session.close();
    const wrapperProof = await waitForStudioProcessExit({ child: wrapper,
      owned: [wrapperRow, studioRow, rendererRow], census: async () => [authorityRow] });
    expect(nativeProof).toMatchObject({ passed: true, processId: 801, exitCode: 0, remainingOwned: 0 });
    expect(wrapperProof).toMatchObject({ passed: true, processId: 800, exitCode: 0, remainingOwned: 0 });
    expect(requestClose).toHaveBeenCalledOnce();
  });

  it("rejects a nonzero wrapper even when native Studio exit was proven", async () => {
    const { session } = makeSession({ native: { ...liveProcess(801), exitCode: 0 } });
    await expect(session.close()).resolves.toMatchObject({ processId: 801, exitCode: 0 });
    await expect(waitForStudioProcessExit({ child: { ...liveProcess(800), exitCode: 7 },
      owned: [wrapperRow, studioRow], census: async () => [] }))
      .rejects.toThrow(/STUDIO_EXIT_NOT_CLEAN/);
  });

  it("cannot infer native exit from a zero wrapper exit and empty process census", async () => {
    const native = liveProcess(801);
    const wrapperProof = await waitForStudioProcessExit({ child: { ...liveProcess(800), exitCode: 0 },
      owned: [wrapperRow], census: async () => [] });
    expect(wrapperProof.processId).toBe(800);
    let elapsed = 0;
    await expect(waitForStudioProcessExit({ child: native, owned: [studioRow], census: async () => [],
      now: () => elapsed, sleep: async ms => { elapsed += ms; }, timeoutMs: 300, pollMs: 100 }))
      .rejects.toThrow(/QA_STEP_TIMEOUT/);
    expect(native.exitCode).toBeNull();
  });

  it("refuses nonzero native exit independently of successful wrapper cleanup", async () => {
    const { session, diagnostics } = makeSession({ native: { ...liveProcess(801), exitCode: 9 } });
    await expect(session.close()).rejects.toThrow(/STUDIO_EXIT_NOT_CLEAN/);
    expect(diagnostics[0].observations[0]).toMatchObject({ processId: 801, processExitCode: 9 });
    await expect(waitForStudioProcessExit({ child: { ...liveProcess(800), exitCode: 0 },
      owned: [wrapperRow], census: async () => [] })).resolves.toMatchObject({ processId: 800, exitCode: 0 });
  });

  it("retains a surviving Studio renderer and refuses a successful parent exit", async () => {
    vi.useFakeTimers();
    try {
      const { session, diagnostics } = makeSession({ native: { ...liveProcess(801), exitCode: 0 },
        census: async () => [rendererRow, authorityRow] });
      const failure = expect(session.close({ timeoutMs: 300 })).rejects.toThrow(/QA_STEP_TIMEOUT/);
      await vi.advanceTimersByTimeAsync(300);
      await failure;
      expect(diagnostics[0].observations[0]).toMatchObject({
        processId: 801, processExitCode: 0, remainingOwned: 1, closeInvocations: 1
      });
    } finally { vi.useRealTimers(); }
  });

  it("propagates native monitor failure, retains token-free diagnostics, and never retries close", async () => {
    const monitorFailure = Object.assign(Error("private-token in untrusted monitor detail"), { code: "NATIVE_HANDLE_UNAVAILABLE" });
    const { session, diagnostics, requestClose } = makeSession({
      native: { ...liveProcess(801), exitCode: 0 }, exitFailure: () => monitorFailure
    });
    await expect(session.close()).rejects.toBe(monitorFailure);
    await expect(session.close({ stage: "cleanup-studio-close" })).rejects.toBe(monitorFailure);
    expect(requestClose).toHaveBeenCalledOnce();
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics[1].observations).toHaveLength(2);
    expect(diagnostics[1].observations[1]).toMatchObject({
      stage: "cleanup-studio-close", classification: "NATIVE_HANDLE_UNAVAILABLE", closeInvocations: 1
    });
    expect(JSON.stringify(diagnostics)).not.toContain("private-token");
  });

  it("joins concurrent close observers while native exit remains independently pending", async () => {
    vi.useFakeTimers();
    try {
      const native = liveProcess(801);
      const { session, requestClose } = makeSession({ native,
        requestClose: () => new Promise<void>(() => {}) });
      const primary = session.close({ timeoutMs: 1000 });
      const cleanup = session.close({ stage: "cleanup-studio-close", timeoutMs: 1000 });
      await vi.advanceTimersByTimeAsync(150);
      expect(requestClose).toHaveBeenCalledOnce();
      native.exitCode = 0;
      await vi.advanceTimersByTimeAsync(150);
      await expect(primary).resolves.toMatchObject({ processId: 801, exitCode: 0 });
      await expect(cleanup).resolves.toMatchObject({ processId: 801, exitCode: 0 });
      expect(session.state.invocations).toBe(1);
      expect(session.state.outcome).toBe("pending");
    } finally { vi.useRealTimers(); }
  });

  it("requires the wrapper's own exit after native Studio has gone", async () => {
    const { session } = makeSession({ native: { ...liveProcess(801), exitCode: 0 } });
    await expect(session.close()).resolves.toMatchObject({ processId: 801 });
    let elapsed = 0;
    await expect(waitForStudioProcessExit({ child: liveProcess(800), owned: [wrapperRow],
      census: async () => [wrapperRow, authorityRow], now: () => elapsed,
      sleep: async ms => { elapsed += ms; }, timeoutMs: 300, pollMs: 100, label: "portable-wrapper-close" }))
      .rejects.toThrow(/QA_STEP_TIMEOUT: portable-wrapper-close/);
  });
});
