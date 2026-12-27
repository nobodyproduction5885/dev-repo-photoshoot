import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PNG } from "pngjs";
import { projectManifestSchema } from "../src/shared/schema";
import type { LoadedProject } from "../src/shared/types";
import { decodeNativeFrame, nativePng, type WindowsHelper } from "../src/server/windows-helper";
import { WindowsTargets } from "../src/server/windows-targets";
import { WindowsCaptureRunner } from "../src/server/windows-capture-runner";
import type { ProjectStore } from "../src/server/project-store";

const identity = { hwnd: "1234", pid: 42, threadId: 43, created: "123456789", executablePath: "C:\\qa\\fixture.exe",
  executable: "fixture.exe", executableFileId: "1:1234", windowClass: "QA", title: "Fixture", integrity: 8192,
  bounds: [0, 0, 2, 1], visible: true, minimized: false, cloaked: false, protectionKnown: true, displayAffinity: 0, refusal: "OK" };
const header = { protocol: 1, ok: true, width: 2, height: 1, stride: 8, byteLength: 8, pixelFormat: "BGRA8_UNORM",
  alpha: "surface-preserved", color: "SDR-UNORM-HDR-not-guaranteed", identity };
const pixels = Buffer.from([3, 2, 1, 255, 6, 5, 4, 77]);
const inspection = { protocol: 1 as const, ok: true as const, truncated: false, nodes: [
  { id: "n0", parentId: null, depth: 0, automationId: "", controlType: 50032, controlTypeName: "window", name: "Fixture",
    className: "QA", frameworkId: "Win32", enabled: true, offscreen: false, keyboardFocusable: false, password: false,
    bounds: [0, 0, 480, 320], patterns: { invoke: false, value: false, selectionItem: false, toggle: false, expandCollapse: false } },
  { id: "n1", parentId: "n0", depth: 1, automationId: "1001", controlType: 50000, controlTypeName: "button", name: "Save fixture",
    className: "Button", frameworkId: "Win32", enabled: true, offscreen: false, keyboardFocusable: true, password: false,
    bounds: [28, 28, 120, 30], patterns: { invoke: true, value: false, selectionItem: false, toggle: false, expandCollapse: false } },
  { id: "n2", parentId: "n0", depth: 1, automationId: "1003", controlType: 50004, controlTypeName: "edit", name: "",
    className: "Edit", frameworkId: "Win32", enabled: true, offscreen: false, keyboardFocusable: true, password: true,
    bounds: [28, 112, 180, 28], patterns: { invoke: false, value: true, selectionItem: false, toggle: false, expandCollapse: false } },
  { id: "n3", parentId: "n0", depth: 1, automationId: "wpf-1", controlType: 50000, controlTypeName: "button", name: "WPF action",
    className: "Button", frameworkId: "WPF", enabled: true, offscreen: false, keyboardFocusable: true, password: false,
    bounds: [240, 112, 120, 28], patterns: { invoke: true, value: false, selectionItem: false, toggle: false, expandCollapse: false } }
] };
const manifest = { version: 1, id: "qa", name: "QA", repositoryRoot: ".", target: { kind: "windows", selector: { executable: "fixture.exe", windowClass: "QA" } } };
const project = () => ({ manifest: structuredClone(manifest), root: "fixture-root", scenes: [], shots: [], packs: [] }) as LoadedProject;
const registries: WindowsTargets[] = [];
const directories: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(registries.splice(0).map(registry => registry.close()));
  await Promise.all(directories.splice(0).map(directory => fs.rm(directory, { recursive: true, force: true })));
});
function registry(windowCount = 1) {
  const p = project();
  const helper = { close: vi.fn(async () => {}), request: vi.fn(async (op: string) => op === "discover"
    ? { response: { protocol: 1, ok: true, windows: Array.from({ length: windowCount }, (_, candidate) => ({ ...identity, hwnd: String(1234 + candidate), candidate })) } }
    : op === "inspect" ? { response: inspection }
    : op === "action" ? { response: { protocol: 1, ok: true, action: "invoke", transport: "win32-button-command" } }
    : { response: header, pixels }) };
  const targets = new WindowsTargets({ get: async () => p } as unknown as ProjectStore, async () => helper as unknown as WindowsHelper);
  registries.push(targets);
  return { targets, p, helper };
}
async function reviewed() {
  const f = registry(); const discovery = await f.targets.discover("qa");
  await f.targets.review("qa", { discoveryId: discovery.discoveryId, hwnd: "1234", reviewConfirmed: true });
  return f;
}

describe("portable native target schema", () => {
  it("accepts only portable native selector constraints", () => {
    expect(projectManifestSchema.parse(manifest).target).toEqual(manifest.target);
  });
  it.each(["hwnd", "pid", "created", "integrity", "executablePath", "bounds"])("rejects transient %s", key => {
    expect(() => projectManifestSchema.parse({ ...manifest, target: { ...manifest.target, selector: { ...manifest.target.selector, [key]: "value" } } })).toThrow();
  });
  it.each(["C:\\fixture.exe", "../fixture.exe", "\\\\server\\fixture.exe"])("rejects absolute or relative executable paths: %s", executable => {
    expect(() => projectManifestSchema.parse({ ...manifest, target: { ...manifest.target, selector: { executable, windowClass: "QA" } } })).toThrow();
  });
  it("requires executable and class; never title alone", () => {
    expect(() => projectManifestSchema.parse({ ...manifest, target: { kind: "windows", selector: { title: "Fixture" } } })).toThrow();
  });
});

describe("native pixel protocol", () => {
  it("converts BGRA to PNG without changing alpha or channel values", () => {
    const frame = decodeNativeFrame(header, pixels); const png = PNG.sync.read(nativePng(frame));
    expect(png.width).toBe(2); expect(png.height).toBe(1);
    expect([...png.data]).toEqual([1, 2, 3, 255, 4, 5, 6, 77]);
  });
  it.each([{ width: 4097 }, { height: 0 }, { stride: 12 }, { byteLength: 64 * 1024 * 1024 + 1 }, { protocol: 2 }, { pixelFormat: "RGBA" }])("refuses malformed frame metadata %j", change => {
    expect(() => decodeNativeFrame({ ...header, ...change }, pixels)).toThrow();
  });
  it("rejects short or excessive pixel bodies", () => {
    expect(() => decodeNativeFrame(header, pixels.subarray(0, 7))).toThrow(/PIXEL_LENGTH/);
    expect(() => decodeNativeFrame(header, Buffer.alloc(9))).toThrow(/PIXEL_LENGTH/);
  });
});

describe("transient native reviews", () => {
  it("bounds concurrent support probes before spawning helpers", async () => {
    let finish!: () => void;
    const barrier = new Promise<void>(resolve => { finish = resolve; });
    const fake = { close: vi.fn(async () => {}), support: async () => { await barrier; return { supported: true }; } };
    const start = vi.fn(async () => fake as unknown as WindowsHelper);
    const targets = new WindowsTargets({} as ProjectStore, start); registries.push(targets);
    const probes = Array.from({ length: 4 }, () => targets.support());
    await expect(targets.support()).rejects.toThrow(/SESSION_LIMIT/);
    expect(start).toHaveBeenCalledTimes(4); finish(); await Promise.all(probes);
    expect(fake.close).toHaveBeenCalledTimes(4);
  });
  it("does not treat a unique match as authorization", async () => {
    const f = registry(); expect((await f.targets.discover("qa")).resolution).toBe("unique");
    await expect(f.targets.capture(f.p)).rejects.toThrow(/REVIEW_REQUIRED/);
  });
  it("requires explicit review of one HWND from an ambiguous discovery", async () => {
    const f = registry(2); const found = await f.targets.discover("qa");
    expect(found.resolution).toBe("ambiguous");
    await expect(f.targets.review("qa", { discoveryId: found.discoveryId, hwnd: "999", reviewConfirmed: true })).rejects.toThrow(/IDENTITY_MISMATCH/);
    await expect(f.targets.review("qa", { discoveryId: found.discoveryId, hwnd: "1234", reviewConfirmed: false })).rejects.toThrow(/REVIEW_REQUIRED/);
    await f.targets.review("qa", { discoveryId: found.discoveryId, hwnd: "1234", reviewConfirmed: true });
    expect((await f.targets.capture(f.p)).pixels).toEqual(pixels);
  });
  it("invalidates review when the selector changes", async () => {
    const f = await reviewed(); if (f.p.manifest.target.kind === "windows") f.p.manifest.target.selector.title = "new";
    await expect(f.targets.capture(f.p)).rejects.toThrow(/REVIEW_EXPIRED/);
  });
  it("re-discovery invalidates the old review and closes its helper", async () => {
    const f = await reviewed(); await f.targets.discover("qa");
    expect(f.helper.close).toHaveBeenCalledOnce(); await expect(f.targets.capture(f.p)).rejects.toThrow(/REVIEW_REQUIRED/);
  });
  it("rejects mismatching returned identity before the runner sees pixels", async () => {
    const f = await reviewed();
    f.helper.request.mockImplementationOnce(async () => ({ response: { ...header, identity: { ...identity, pid: 99 } }, pixels }));
    await expect(f.targets.capture(f.p)).rejects.toThrow(/IDENTITY_MISMATCH/);
    await expect(f.targets.capture(f.p)).rejects.toThrow(/REVIEW_REQUIRED/);
  });
  it("has a finite review lifetime", async () => {
    const f = await reviewed(); vi.useFakeTimers(); vi.setSystemTime(Date.now() + 120000);
    await expect(f.targets.capture(f.p)).rejects.toThrow(/REVIEW_EXPIRED/);
  });
  it("requires review before bounded UIA inspection", async () => {
    const f = registry();
    await expect(f.targets.inspect("qa")).rejects.toThrow(/REVIEW_REQUIRED/);
    expect(f.helper.request).not.toHaveBeenCalledWith("inspect", expect.anything());
  });
  it("returns bounded semantic inspection through the retained reviewed helper", async () => {
    const f = await reviewed();
    const result = await f.targets.inspect("qa");
    expect(result).toMatchObject(inspection);
    expect(result.inspectionId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(result.nodes[1]).toMatchObject({ automationId: "1001", controlTypeName: "button", name: "Save fixture" });
    expect(result.nodes[2]).toMatchObject({ password: true, name: "" });
    expect(f.helper.request).toHaveBeenCalledWith("inspect", { candidate: 0, hwnd: "1234" });
    expect(JSON.stringify(result)).not.toMatch(/123456789|executablePath|integrity|fixture-secret/);
  });
  it("previews and executes one explicitly reviewed Invoke action", async () => {
    const f = await reviewed();
    const inspected = await f.targets.inspect("qa");
    const preview = await f.targets.previewAction("qa", { inspectionId: inspected.inspectionId, nodeId: "n1", action: "invoke" });
    expect(preview).toMatchObject({
      action: "invoke",
      transport: "win32-button-command",
      target: { automationId: "1001", controlType: 50000, controlTypeName: "button", name: "Save fixture" }
    });
    expect(JSON.stringify(preview)).not.toMatch(/hwnd|pid|created|integrity|executablePath|fixture-secret/);
    await expect(f.targets.executeAction("qa", { actionReviewId: preview.actionReviewId, reviewConfirmed: false })).rejects.toThrow(/REVIEW_REQUIRED/);
    expect(await f.targets.executeAction("qa", { actionReviewId: preview.actionReviewId, reviewConfirmed: true })).toEqual({
      executed: true, action: "invoke", transport: "win32-button-command"
    });
    expect(f.helper.request).toHaveBeenCalledWith("action", {
      candidate: 0,
      hwnd: "1234",
      action: "invoke",
      target: expect.objectContaining({ automationId: "1001", controlType: 50000, name: "Save fixture" })
    });
    await expect(f.targets.previewAction("qa", { inspectionId: inspected.inspectionId, nodeId: "n1", action: "invoke" })).rejects.toThrow(/UIA_INSPECTION_STALE/);
  });
  it("refuses unstable, sensitive, unsupported, and stale inspected controls before action execution", async () => {
    const f = await reviewed();
    const first = await f.targets.inspect("qa");
    await expect(f.targets.previewAction("qa", { inspectionId: first.inspectionId, nodeId: "n0", action: "invoke" })).rejects.toThrow(/UIA_TARGET_UNSTABLE/);
    await expect(f.targets.previewAction("qa", { inspectionId: first.inspectionId, nodeId: "n2", action: "invoke" })).rejects.toThrow(/SENSITIVE_CONTROL/);
    await expect(f.targets.previewAction("qa", { inspectionId: first.inspectionId, nodeId: "n3", action: "invoke" })).rejects.toThrow(/ACTION_UNSUPPORTED/);
    await expect(f.targets.previewAction("qa", { inspectionId: first.inspectionId, nodeId: "n1", action: "toggle" })).rejects.toThrow(/BAD_REQUEST/);
    const second = await f.targets.inspect("qa");
    await expect(f.targets.previewAction("qa", { inspectionId: first.inspectionId, nodeId: "n1", action: "invoke" })).rejects.toThrow(/UIA_INSPECTION_STALE/);
    expect(second.inspectionId).not.toBe(first.inspectionId);
    expect(f.helper.request).not.toHaveBeenCalledWith("action", expect.anything());
  });
});

describe("native runner boundary", () => {
  async function context() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "photoshoot-native-unit-")); directories.push(directory);
    return { project: project(), scene: { version: 1 as const, id: "static", name: "Static", path: "", steps: [] },
      shot: { version: 1 as const, id: "full", name: "Full", sceneId: "static", viewport: { width: 2, height: 1 }, frame: { kind: "viewport" as const },
        validation: {}, composition: { width: 320, height: 240, background: "black", padding: 0, radius: 0, shadow: false },
        output: { filename: "qa.png", approvedDirectory: "approved" } }, rawPath: path.join(directory, "raw.png") };
  }
  it("writes only a validated PNG and portable source facts", async () => {
    const capture = vi.fn(async () => decodeNativeFrame(header, pixels));
    const runner = new WindowsCaptureRunner({ capture } as unknown as WindowsTargets); const c = await context();
    const result = await runner.capture(c);
    expect(result.source).toBe("windows:fixture.exe/QA"); expect(result.framePixels).toEqual({ x: 0, y: 0, width: 2, height: 1 });
    expect(PNG.sync.read(await fs.readFile(c.rawPath)).width).toBe(2);
    expect(JSON.stringify(result)).not.toMatch(/123456789|executablePath|hwnd|integrity/);
  });
  it.each(["actions", "validation", "anchor", "defaults", "route"])("refuses native %s semantics before capture", async mode => {
    const capture = vi.fn(); const runner = new WindowsCaptureRunner({ capture } as unknown as WindowsTargets); const c = await context();
    if (mode === "actions") (c.scene.steps as unknown[]).push({ action: "wait", milliseconds: 10 });
    if (mode === "validation") c.shot.validation = { requiredText: ["secret"] };
    if (mode === "anchor") c.shot.frame = { kind: "anchor" } as unknown as typeof c.shot.frame;
    if (mode === "defaults") c.project.manifest.defaults = { colorScheme: "dark" };
    if (mode === "route") c.scene.path = "/";
    await expect(runner.capture(c)).rejects.toThrow(/UNSUPPORTED_NATIVE_SEMANTICS/); expect(capture).not.toHaveBeenCalled();
    await expect(fs.access(c.rawPath)).rejects.toThrow();
  });
  it("refuses changed dimensions without raw output", async () => {
    const runner = new WindowsCaptureRunner({ capture: async () => decodeNativeFrame(header, pixels) } as unknown as WindowsTargets);
    const c = await context(); c.shot.viewport.width = 480;
    await expect(runner.capture(c)).rejects.toThrow(/WINDOW_SIZE_MISMATCH/); await expect(fs.access(c.rawPath)).rejects.toThrow();
  });

  it("retains portable capture diagnostics when raw PNG write fails late", async () => {
    const runner = new WindowsCaptureRunner({ capture: async () => decodeNativeFrame(header, pixels) } as unknown as WindowsTargets);
    const c = await context();
    await fs.mkdir(c.rawPath);
    await expect(runner.capture(c)).rejects.toThrow();
    expect(runner.currentCapture()).toMatchObject({
      source: "windows:fixture.exe/QA",
      framePixels: { x: 0, y: 0, width: 2, height: 1 },
      validation: { passed: true }
    });
  });
});
