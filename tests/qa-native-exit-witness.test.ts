import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acquireNativeStudioWitness, type NativeStudioIdentity } from "../scripts/qa-native-exit-witness.mjs";

const identity = { ProcessId: 711, ParentProcessId: 700, ExecutablePath: "C:\\Extracted\\Repo Photoshoot.exe", CreationDate: "2026-10-30T17:14:01.123Z" };
const powershell = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
const evidencePath = "C:\\Evidence\\native-exit.jsonl";
const creationFileTime = "134378540411230000";
const ready = { event: "ready", processId: 711, parentProcessId: 700, executable: identity.ExecutablePath,
  creationDate: identity.CreationDate, creationFileTime, accessMask: 0x101000, alive: true };
const nativeExit = (exitCode = 0) => ({ event: "exit", processId: 711, creationFileTime, exitCode, signaled: true });

class FakeMonitor extends EventEmitter {
  pid = 900;
  stdout = new PassThrough();
  stdin = new PassThrough();
  observe(value: unknown) { this.stdout.write(JSON.stringify(value) + "\n"); }
  finish(code: number | null = 0, signal: string | null = null) { this.stdout.end(); this.emit("close", code, signal); }
}

function start(options: Partial<Parameters<typeof acquireNativeStudioWitness>[0]> = {}) {
  const monitor = new FakeMonitor();
  const spawnMonitor = vi.fn(() => monitor as unknown as ChildProcess);
  const pending = acquireNativeStudioWitness({ identity, powershell, evidencePath, spawnMonitor, ...options });
  return { monitor, spawnMonitor, pending };
}

async function acquired() {
  const run = start();
  run.monitor.observe(ready);
  return { ...run, witness: await run.pending };
}

afterEach(() => vi.useRealTimers());

describe("native Studio process-handle witness adapter", () => {
  it("acquires a distinct Studio identity and publishes only its handle's exit after successful monitor completion", async () => {
    const { monitor, spawnMonitor, witness } = await acquired();
    expect(witness.child).toEqual({ pid: 711, exitCode: null, signalCode: null });
    expect(witness.evidence).toMatchObject({ mechanism: "windows-process-handle", monitorPid: 900, evidencePath,
      ready: { processId: 711, parentProcessId: 700, creationFileTime, accessMask: 0x101000 } });
    const [command, args, spawnOptions] = spawnMonitor.mock.calls[0] as unknown as [string, string[], object];
    expect(command).toBe(powershell);
    expect(args.slice(-4)).toEqual(["-TimeoutMs", "450000", "-EvidencePath", evidencePath]);
    expect(spawnOptions).toEqual({ windowsHide: true, shell: false, stdio: ["pipe", "pipe", "ignore"] });
    expect(JSON.parse(monitor.stdin.read().toString())).toEqual(identity);
    monitor.observe(nativeExit());
    expect(witness.child.exitCode).toBeNull();
    monitor.finish();
    expect(witness.child).toEqual({ pid: 711, exitCode: 0, signalCode: null });
    expect(witness.failure()).toBeUndefined();
  });

  it("retains a nonzero native exit independently from the monitor's successful exit", async () => {
    const { monitor, witness } = await acquired();
    monitor.observe(nativeExit(37));
    monitor.finish(0);
    expect(witness.child.exitCode).toBe(37);
    expect(witness.evidence).toMatchObject({ exit: { exitCode: 37 }, monitorExit: { exitCode: 0, signalCode: null } });
  });

  it.each([
    ["inaccessible handle", "NATIVE_STUDIO_HANDLE_INACCESSIBLE"],
    ["native exit timeout", "NATIVE_STUDIO_EXIT_TIMEOUT"],
    ["durable evidence failure", "NATIVE_STUDIO_OBSERVER_WRITE_FAILED"]
  ])("retains %s without disclosing raw errors or accepting monitor zero", async (_label, code) => {
    const { monitor, witness } = await acquired();
    monitor.observe({ event: "error", code, message: "Bearer secret-token", CommandLine: "private-command" });
    monitor.finish();
    expect(witness.failure()).toMatchObject({ code, witnessEvidence: witness.evidence });
    expect(witness.child.exitCode).toBeNull();
    expect(JSON.stringify(witness.evidence)).not.toMatch(/Bearer|secret-token|CommandLine|private-command/);
  });

  it("returns acquisition failure with token-free evidence before ready", async () => {
    const run = start();
    run.monitor.observe({ event: "error", code: "NATIVE_STUDIO_HANDLE_INACCESSIBLE", message: "private-token" });
    await expect(run.pending).rejects.toMatchObject({ code: "NATIVE_STUDIO_HANDLE_INACCESSIBLE",
      witnessEvidence: { ready: null, exit: null, failureCode: "NATIVE_STUDIO_HANDLE_INACCESSIBLE" } });
    run.monitor.finish(1);
  });

  it.each([
    { processId: 700 }, { parentProcessId: 701 }, { executable: "C:\\Package\\Portable.exe" },
    { creationDate: "2026-10-30T17:15:01.123Z" }, { creationFileTime: "invalid" }, { alive: false }, { accessMask: 0x1fffff }
  ])("refuses changed or unverified handle identity %j", async change => {
    const run = start();
    run.monitor.observe({ ...ready, ...change });
    await expect(run.pending).rejects.toMatchObject({ code: "NATIVE_WITNESS_IDENTITY_MISMATCH", witnessEvidence: { ready: null } });
    run.monitor.finish(1);
  });

  it.each([{ processId: 712 }, { creationFileTime: "134378540411230001" }, { signaled: false }, { exitCode: -1 }, { exitCode: 0x100000000 }])(
    "refuses reused or malformed native exit identity %j", async change => {
      const { monitor, witness } = await acquired();
      monitor.observe({ ...nativeExit(), ...change });
      monitor.finish();
      expect(witness.failure()?.code).toBe("NATIVE_WITNESS_IDENTITY_MISMATCH");
      expect(witness.child.exitCode).toBeNull();
    });

  it.each([[1, null], [null, "SIGTERM"]] as const)("does not publish native zero when monitor exits %s/%s", async (code, signal) => {
    const { monitor, witness } = await acquired();
    monitor.observe(nativeExit());
    monitor.finish(code, signal);
    expect(witness.evidence.exit?.exitCode).toBe(0);
    expect(witness.failure()?.code).toBe("NATIVE_WITNESS_INCOMPLETE");
    expect(witness.child.exitCode).toBeNull();
  });

  it("requires a native exit event even when the observer exits zero", async () => {
    const { monitor, witness } = await acquired();
    monitor.finish();
    expect(witness.failure()?.code).toBe("NATIVE_WITNESS_INCOMPLETE");
    expect(witness.child.exitCode).toBeNull();
  });

  it("latches acquisition timeout and cannot recover from late ready/exit/monitor zero", async () => {
    vi.useFakeTimers();
    const run = start({ timeoutMs: 25 });
    const failure = run.pending.catch(error => error);
    await vi.advanceTimersByTimeAsync(26);
    const error = await failure;
    expect(error.code).toBe("NATIVE_WITNESS_ACQUISITION_TIMEOUT");
    run.monitor.observe(ready);
    run.monitor.observe(nativeExit());
    run.monitor.finish();
    expect(error.witnessEvidence).toMatchObject({ failureCode: "NATIVE_WITNESS_ACQUISITION_TIMEOUT", ready: null, exit: null,
      monitorExit: { exitCode: 0, signalCode: null } });
  });

  it("does not return successful acquisition if ready and failure arrive in one stream turn", async () => {
    const run = start();
    run.monitor.stdout.write(JSON.stringify(ready) + "\n" + JSON.stringify({ event: "error", code: "NATIVE_STUDIO_EXIT_TIMEOUT" }) + "\n");
    await expect(run.pending).rejects.toMatchObject({ code: "NATIVE_STUDIO_EXIT_TIMEOUT", witnessEvidence: { ready: { processId: 711 } } });
    run.monitor.finish(1);
  });

  it.each(["ready", "exit"])("refuses a duplicate %s protocol event", async event => {
    const { monitor, witness } = await acquired();
    if (event === "exit") monitor.observe(nativeExit());
    monitor.observe(event === "ready" ? ready : nativeExit());
    monitor.finish();
    expect(witness.failure()?.code).toBe("NATIVE_WITNESS_PROTOCOL_INVALID");
    expect(witness.child.exitCode).toBeNull();
  });

  it("keeps wrapper exit separate from the native witness", async () => {
    const { monitor, witness } = await acquired();
    const wrapper = { pid: identity.ParentProcessId, exitCode: 0 };
    expect(witness.child.pid).not.toBe(wrapper.pid);
    expect(witness.child.exitCode).toBeNull();
    monitor.observe(nativeExit(42));
    monitor.finish();
    expect(wrapper.exitCode).toBe(0);
    expect(witness.child.exitCode).toBe(42);
  });

  it.each(["Bearer private-token", "NATIVE_PRIVATE_TOKEN"])("allowlists input and output fields and classifies arbitrary error %s", async code => {
    const run = start({ identity: { ...identity, CommandLine: "private-token" } as NativeStudioIdentity });
    run.monitor.observe({ ...ready, AuthenticationToken: "private-token" });
    const witness = await run.pending;
    expect(run.monitor.stdin.read().toString()).not.toContain("private-token");
    run.monitor.observe({ event: "error", code, message: "private-token" });
    run.monitor.finish(1);
    expect(witness.failure()?.message).toBe("NATIVE_WITNESS_FAILED");
    expect(JSON.stringify(witness.evidence)).not.toContain("private-token");
    expect(JSON.stringify(witness.evidence)).not.toContain(code);
  });

  it.each(["spawn", "stdin", "stdout"])("attaches safe evidence for %s failure", async source => {
    if (source === "spawn") {
      const run = start({ spawnMonitor: () => { throw Error("private-token"); } });
      await expect(run.pending).rejects.toMatchObject({ code: "NATIVE_WITNESS_START_FAILED", message: "NATIVE_WITNESS_START_FAILED",
        witnessEvidence: { failureCode: "NATIVE_WITNESS_START_FAILED", monitorPid: null } });
      return;
    }
    const run = start();
    run.monitor[source as "stdin" | "stdout"].emit("error", Error("private-token"));
    await expect(run.pending).rejects.toMatchObject({ code: source === "stdin" ? "NATIVE_WITNESS_INPUT_FAILED" : "NATIVE_WITNESS_OUTPUT_FAILED",
      witnessEvidence: { ready: null } });
    run.monitor.finish(1);
  });

  it.each([
    { identity: { ...identity, ProcessId: 0 } }, { identity: { ...identity, ParentProcessId: identity.ProcessId } },
    { identity: { ...identity, ProcessId: 0x100000000 } }, { identity: { ...identity, CreationDate: "not-a-date" } },
    { identity: { ...identity, ExecutablePath: "relative.exe" } }, { powershell: "pwsh.exe" },
    { evidencePath: "relative.jsonl" }, { evidencePath: "C:\\Evidence\\bad\0.jsonl" },
    { timeoutMs: 0 }, { timeoutMs: 480001 }, { timeoutMs: 1.5 }
  ])("rejects invalid acquisition input before spawning %j", async options => {
    const run = start(options);
    await expect(run.pending).rejects.toMatchObject({ code: "NATIVE_WITNESS_INPUT_INVALID",
      witnessEvidence: { ready: null, exit: null, monitorPid: null, failureCode: "NATIVE_WITNESS_INPUT_INVALID" } });
    expect(run.spawnMonitor).not.toHaveBeenCalled();
  });
});
