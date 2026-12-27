import { describe, expect, it } from "vitest";
import { outstandingOwnedProcesses, waitForOwnedShutdown } from "../scripts/qa-owned-shutdown.mjs";

const old = { ProcessId: 101, ParentProcessId: 7, ExecutablePath: "C:\\App\\Repo Photoshoot.exe", CreationDate: "2026-10-07T01:00:00Z" };
const live = { ...old };

function fakeClock() {
  let elapsed = 0;
  return {
    now: () => elapsed,
    sleep: async (ms: number) => { elapsed += ms; }
  };
}

describe("owned packaged process shutdown witness", () => {
  it("waits for natural process exit and TCP-port closure without hiding a delayed exit", async () => {
    const clock = fakeClock();
    let samples = 0;
    const proof = await waitForOwnedShutdown({
      owned: [old],
      census: async () => (++samples <= 2 ? [live] : []),
      isApiPortOpen: async () => samples <= 3,
      ...clock, timeoutMs: 1000, pollMs: 100
    });
    expect(proof).toMatchObject({ passed: true, attempts: 4, remaining: [], apiPortOpen: false });
    expect(proof.elapsedMs).toBe(300);
  });

  it("fails with the exact owned residue after a finite deadline", async () => {
    const clock = fakeClock();
    const proof = await waitForOwnedShutdown({
      owned: [old], census: async () => [live], isApiPortOpen: async () => false,
      ...clock, timeoutMs: 300, pollMs: 100
    });
    expect(proof).toMatchObject({ passed: false, attempts: 4, remaining: [live], apiPortOpen: false });
  });

  it("fails when the listener remains open despite all owned processes disappearing", async () => {
    const clock = fakeClock();
    const proof = await waitForOwnedShutdown({
      owned: [old], census: async () => [], isApiPortOpen: async () => true,
      ...clock, timeoutMs: 200, pollMs: 100
    });
    expect(proof).toMatchObject({ passed: false, remaining: [], apiPortOpen: true });
  });

  it("does not count a reused PID with a different creation time as the old process", () => {
    expect(outstandingOwnedProcesses([old], [{ ...live, CreationDate: "2026-10-07T01:05:00Z" }])).toEqual([]);
  });

  it("matches process path case-insensitively and conservatively if creation time is absent", () => {
    expect(outstandingOwnedProcesses([old], [{ ...live, ExecutablePath: "c:\\app\\repo photoshoot.exe", CreationDate: null }])).toHaveLength(1);
  });

  it.each([null, "", "C:\\Other\\different.exe"])("retains an owned PID when its executable path becomes %s", ExecutablePath => {
    expect(outstandingOwnedProcesses([old], [{ ...live, ExecutablePath }])).toHaveLength(1);
    expect(outstandingOwnedProcesses([old], [{ ...live, ExecutablePath, CreationDate: null }])).toHaveLength(1);
  });

  it("requires two recorded creation times before treating changed executable identity as PID reuse", () => {
    const replacement = { ...live, ExecutablePath: "C:\\Other\\replacement.exe", CreationDate: "2026-10-07T01:05:00Z" };
    expect(outstandingOwnedProcesses([old], [replacement])).toEqual([]);
    expect(outstandingOwnedProcesses([{ ...old, CreationDate: null }], [replacement])).toEqual([replacement]);
  });

  it("does not turn an inaccessible executable into a successful authority shutdown", async () => {
    const inaccessible = { ...live, ExecutablePath: null };
    const proof = await waitForOwnedShutdown({
      owned: [old], census: async () => [inaccessible], isApiPortOpen: async () => false,
      ...fakeClock(), timeoutMs: 200, pollMs: 100
    });
    expect(proof).toMatchObject({ passed: false, remaining: [inaccessible], apiPortOpen: false });
  });

  it("refuses missing process-ownership evidence", async () => {
    await expect(waitForOwnedShutdown({
      owned: [], census: async () => [], isApiPortOpen: async () => false
    })).rejects.toThrow(/No owned processes/);
  });
});
