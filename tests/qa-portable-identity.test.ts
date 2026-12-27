import { describe, expect, it } from "vitest";
import { inspectPortableStudioIdentity } from "../scripts/qa-portable-identity.mjs";

const wrapperExe = "C:\\Package\\Repo-Photoshoot-Portable-0.3.0-x64.exe";
const studioExe = "C:\\Temp\\nsiABCD.tmp\\app\\Repo Photoshoot.exe";
const wrapperRow = { ProcessId: 200, ParentProcessId: 100, ExecutablePath: wrapperExe, CreationDate: "2026-10-30T16:30:00.1234560Z" };
const studioRow = { ProcessId: 201, ParentProcessId: 200, ExecutablePath: studioExe, CreationDate: "2026-10-30T16:30:01.1234560Z" };
const base = () => ({
  wrapper: { pid: 200, exitCode: null, signalCode: null }, executable: wrapperExe,
  rows: [wrapperRow, studioRow], listeners: [{ LocalAddress: "127.0.0.1", OwningProcess: 201 }]
});

describe("portable native Studio selection", () => {
  it("distinguishes the actual CDP Studio from its live NSIS wrapper", () => {
    expect(inspectPortableStudioIdentity(base())).toMatchObject({
      passed: true, classification: "matched", studio: studioRow,
      ancestry: [wrapperRow, studioRow], wrapperIdentity: { child: { pid: 200 } }
    });
  });

  it("allows two loopback address families owned by the same exact process", () => {
    const options = base();
    options.listeners.push({ LocalAddress: "::1", OwningProcess: 201 });
    expect(inspectPortableStudioIdentity(options).passed).toBe(true);
  });

  it.each([
    [[], "listener-missing"],
    [[{ LocalAddress: "127.0.0.1", OwningProcess: 201 }, { LocalAddress: "::1", OwningProcess: 202 }], "listener-ambiguous"],
    [[{ LocalAddress: "0.0.0.0", OwningProcess: 201 }], "listener-nonloopback"],
    [[{ LocalAddress: "::", OwningProcess: 201 }], "listener-nonloopback"],
    [[{ LocalAddress: "127.0.0.1", OwningProcess: 200 }], "listener-is-wrapper"],
    [[{ LocalAddress: "127.0.0.1", OwningProcess: null }], "listener-malformed"],
    [null, "listener-malformed"]
  ])("refuses missing, ambiguous or unrelated listener ownership (%s)", (listeners, classification) => {
    expect(inspectPortableStudioIdentity({ ...base(), listeners })).toMatchObject({ passed: false, classification });
  });

  it.each([
    [[wrapperRow], "studio-pid-missing"],
    [[wrapperRow, studioRow, studioRow], "studio-pid-ambiguous"],
    [[wrapperRow, { ...studioRow, ParentProcessId: 800 }], "studio-parent-mismatch"],
    [[wrapperRow, { ...studioRow, ExecutablePath: "C:\\Temp\\unrelated.exe" }], "studio-executable-mismatch"],
    [[wrapperRow, { ...studioRow, ExecutablePath: "Repo Photoshoot.exe" }], "studio-malformed"],
    [[wrapperRow, { ...studioRow, ExecutablePath: null }], "studio-malformed"],
    [[wrapperRow, { ...studioRow, CreationDate: null }], "studio-creation-time-missing"]
  ])("refuses invalid extracted Studio census identity (%s)", (rows, classification) => {
    expect(inspectPortableStudioIdentity({ ...base(), rows })).toMatchObject({ passed: false, classification });
  });

  it("rejects a descendant that is not the direct NSIS child", () => {
    const intermediate = { ...studioRow, ProcessId: 205 };
    expect(inspectPortableStudioIdentity({ ...base(), rows: [wrapperRow, intermediate, { ...studioRow, ParentProcessId: 205 }] }))
      .toMatchObject({ passed: false, classification: "studio-parent-mismatch" });
  });

  it("refuses competing extracted Studio direct children even with one listener owner", () => {
    const competing = { ...studioRow, ProcessId: 202, ExecutablePath: "C:\\Temp\\other\\Repo Photoshoot.exe" };
    expect(inspectPortableStudioIdentity({ ...base(), rows: [wrapperRow, studioRow, competing] }))
      .toMatchObject({ passed: false, classification: "studio-child-ambiguous" });
  });

  it("rechecks both original creation times and exact executable identities", () => {
    const options = { ...base(), previousWrapper: wrapperRow, previousStudio: studioRow };
    expect(inspectPortableStudioIdentity(options).passed).toBe(true);
    expect(inspectPortableStudioIdentity({ ...options, rows: [{ ...wrapperRow, CreationDate: "new" }, studioRow] }))
      .toMatchObject({ passed: false, classification: "wrapper-pid-reused" });
    expect(inspectPortableStudioIdentity({ ...options, rows: [wrapperRow, { ...studioRow, CreationDate: "new" }] }))
      .toMatchObject({ passed: false, classification: "studio-pid-reused" });
    expect(inspectPortableStudioIdentity({ ...options, rows: [wrapperRow, { ...studioRow, ExecutablePath: "C:\\Temp\\other\\Repo Photoshoot.exe" }] }))
      .toMatchObject({ passed: false, classification: "studio-executable-mismatch" });
    expect(inspectPortableStudioIdentity({ ...options, rows: [wrapperRow, { ...studioRow, ParentProcessId: 777 }] }))
      .toMatchObject({ passed: false, classification: "studio-parent-mismatch" });
  });

  it("does not accept a code-zero wrapper exit as a live Studio identity", () => {
    expect(inspectPortableStudioIdentity({ ...base(), wrapper: { pid: 200, exitCode: 0, signalCode: null } }))
      .toMatchObject({ passed: false, classification: "wrapper-unexpected-exit", studio: null });
  });

  it("rejects a changed native PID even if the new process has the same path", () => {
    expect(inspectPortableStudioIdentity({ ...base(),
      previousWrapper: wrapperRow, previousStudio: studioRow,
      rows: [wrapperRow, { ...studioRow, ProcessId: 202 }],
      listeners: [{ LocalAddress: "127.0.0.1", OwningProcess: 202 }]
    })).toMatchObject({ passed: false, classification: "studio-pid-reused" });
  });

  it("retains only allowlisted diagnostic fields", () => {
    const secret = { CommandLine: "private-token", Environment: "private-token", token: "private-token" };
    const result = inspectPortableStudioIdentity({ ...base(),
      wrapper: { ...base().wrapper, ...secret },
      rows: [{ ...wrapperRow, ...secret }, { ...studioRow, ...secret }],
      listeners: [{ ...base().listeners[0], ...secret }]
    });
    expect(result.passed).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/CommandLine|Environment|token|private-token/);
  });
});
