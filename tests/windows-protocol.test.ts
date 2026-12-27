import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WindowsHelper } from "../src/server/windows-helper";

const identity = { hwnd: "1234", pid: 42, threadId: 43, created: "123", executablePath: "C:\\qa.exe",
  executable: "qa.exe", executableFileId: "1:1234", windowClass: "QA", title: "QA", integrity: 8192,
  bounds: [0, 0, 1, 1], visible: true, minimized: false, cloaked: false, protectionKnown: true, displayAffinity: 0, refusal: "OK" };
const header = { protocol: 1, ok: true, width: 1, height: 1, stride: 4, byteLength: 4,
  pixelFormat: "BGRA8_UNORM", alpha: "surface-preserved", color: "SDR-UNORM-HDR-not-guaranteed", identity };
const inspection = { protocol: 1, ok: true, truncated: false, nodes: [
  { id: "n0", parentId: null, depth: 0, automationId: "", controlType: 50032, controlTypeName: "window", name: "QA",
    className: "QA", frameworkId: "Win32", enabled: true, offscreen: false, keyboardFocusable: false, password: false,
    bounds: [0, 0, 480, 320], patterns: { invoke: false, value: false, selectionItem: false, toggle: false, expandCollapse: false } },
  { id: "n1", parentId: "n0", depth: 1, automationId: "1003", controlType: 50004, controlTypeName: "edit", name: "",
    className: "Edit", frameworkId: "Win32", enabled: true, offscreen: false, keyboardFocusable: true, password: true,
    bounds: [28, 112, 180, 28], patterns: { invoke: false, value: true, selectionItem: false, toggle: false, expandCollapse: false } }
] };
const workers: WindowsHelper[] = [];
function transport() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null,
    kill: vi.fn(() => { child.exitCode = 1; queueMicrotask(() => child.emit("close", 1)); return true; }) });
  // Exercise the real transport with controlled OS streams, without a process.
  const worker = Reflect.construct(WindowsHelper, [child]) as WindowsHelper;
  workers.push(worker); return { worker, child };
}
afterEach(async () => { vi.useRealTimers(); await Promise.all(workers.splice(0).map(worker => worker.close())); });

describe("bounded native helper transport", () => {
  it("accepts fragmented headers and exact-length binary bodies", async () => {
    const { worker, child } = transport(); const pending = worker.request("capture", { candidate: 0, hwnd: "1234" });
    const bytes = Buffer.concat([Buffer.from(JSON.stringify(header) + "\n"), Buffer.from([1,2,3,4])]);
    for (let i = 0; i < bytes.length; i += 7) child.stdout.write(bytes.subarray(i, i + 7));
    expect((await pending).pixels).toEqual(Buffer.from([1,2,3,4]));
  });
  it("accepts bounded inspection responses without a binary body", async () => {
    const { worker, child } = transport();
    const pending = worker.request("inspect", { candidate: 0, hwnd: "1234" });
    child.stdout.write(JSON.stringify(inspection) + "\n");
    const result = await pending;
    expect(result.pixels).toBeUndefined();
    expect(result.response).toEqual(inspection);
  });
  it("accepts a bounded Invoke action response without a binary body", async () => {
    const { worker, child } = transport();
    const pending = worker.request("action", { candidate: 0, hwnd: "1234", action: "invoke", target: {
      automationId: "1001", controlType: 50000, controlTypeName: "button", name: "Save fixture",
      className: "Button", frameworkId: "Win32", bounds: [28, 28, 120, 30]
    } });
    child.stdout.write(JSON.stringify({ protocol: 1, ok: true, action: "invoke", transport: "win32-button-command" }) + "\n");
    const result = await pending;
    expect(result.pixels).toBeUndefined();
    expect(result.response).toEqual({ protocol: 1, ok: true, action: "invoke", transport: "win32-button-command" });
  });
  it("kills action success metadata without an explicit transport", async () => {
    const { worker, child } = transport();
    const pending = worker.request("action", { candidate: 0, hwnd: "1234" });
    child.stdout.write(JSON.stringify({ protocol: 1, ok: true, action: "invoke" }) + "\n");
    await expect(pending).rejects.toThrow(/PROTOCOL_INVALID/);
    expect(child.kill).toHaveBeenCalled();
  });
  it("kills malformed action success metadata", async () => {
    const { worker, child } = transport();
    const pending = worker.request("action", { candidate: 0, hwnd: "1234" });
    child.stdout.write(JSON.stringify({ protocol: 1, ok: true, action: "toggle" }) + "\n");
    await expect(pending).rejects.toThrow(/PROTOCOL_INVALID/);
    expect(child.kill).toHaveBeenCalled();
  });
  it("kills malformed inspection responses that exceed node bounds", async () => {
    const { worker, child } = transport();
    const pending = worker.request("inspect", { candidate: 0, hwnd: "1234" });
    child.stdout.write(JSON.stringify({ ...inspection, nodes: Array.from({ length: 129 }, (_, index) => ({
      ...inspection.nodes[0], id: `n${index}`
    })) }) + "\n");
    await expect(pending).rejects.toThrow(/PROTOCOL_INVALID/);
    expect(child.kill).toHaveBeenCalled();
  });
  it.each(["password-name", "forward-parent", "nonsequential-id"])("kills malformed inspection tree: %s", async kind => {
    const { worker, child } = transport();
    const pending = worker.request("inspect", { candidate: 0, hwnd: "1234" });
    const nodes = structuredClone(inspection.nodes);
    if (kind === "password-name") nodes[1] = { ...nodes[1], password: true, name: "secret" };
    if (kind === "forward-parent") nodes[1] = { ...nodes[1], parentId: "n1" };
    if (kind === "nonsequential-id") nodes[1] = { ...nodes[1], id: "n9" };
    child.stdout.write(JSON.stringify({ ...inspection, nodes }) + "\n");
    await expect(pending).rejects.toThrow(/PROTOCOL_INVALID/);
    expect(child.kill).toHaveBeenCalled();
  });
  it.each(["MINIMIZED", "PROTECTED", "HIGHER_INTEGRITY", "IDENTITY_MISMATCH", "PROTECTION_UNAVAILABLE", "FRAME_TIMEOUT"])("surfaces typed %s refusal without a pixel body", async code => {
    const { worker, child } = transport(); const pending = worker.request("capture");
    child.stdout.write(JSON.stringify({ protocol: 1, ok: false, code }) + "\n");
    await expect(pending).rejects.toMatchObject({ code });
  });
  it.each(["oversized", "invalid-json", "excess-pixels", "wrong-version"])("kills invalid %s output", async kind => {
    const { worker, child } = transport(); const pending = worker.request("capture");
    if (kind === "oversized") child.stdout.write(Buffer.alloc(256 * 1024 + 1, 32));
    if (kind === "invalid-json") child.stdout.write("no\n");
    if (kind === "excess-pixels") child.stdout.write(Buffer.concat([Buffer.from(JSON.stringify(header) + "\n"), Buffer.alloc(5)]));
    if (kind === "wrong-version") child.stdout.write(JSON.stringify({ ...header, protocol: 2 }) + "\n");
    await expect(pending).rejects.toThrow(/PROTOCOL_INVALID/); expect(child.kill).toHaveBeenCalled();
  });
  it("rejects a truncated frame when the process exits", async () => {
    const { worker, child } = transport(); const pending = worker.request("capture");
    child.stdout.write(JSON.stringify(header) + "\n"); child.exitCode = 1; child.emit("close", 1);
    await expect(pending).rejects.toThrow(/HELPER_EXITED/);
  });
  it("terminates an unresponsive helper at the finite request deadline", async () => {
    vi.useFakeTimers(); const { worker, child } = transport();
    const assertion = expect(worker.request("capture")).rejects.toThrow(/HELPER_DEADLINE/);
    await vi.advanceTimersByTimeAsync(12000); await assertion; expect(child.kill).toHaveBeenCalled();
  });
  it("refuses concurrent requests rather than mixing frame bodies", async () => {
    const { worker, child } = transport(); const pending = worker.request("capture");
    await expect(worker.request("capture")).rejects.toThrow(/CAPTURE_BUSY/);
    child.stdout.write(JSON.stringify({ protocol: 1, ok: false, code: "MINIMIZED" }) + "\n");
    await expect(pending).rejects.toThrow(/MINIMIZED/);
  });
});
