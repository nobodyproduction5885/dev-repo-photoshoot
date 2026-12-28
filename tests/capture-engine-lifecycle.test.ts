import * as composer from "../src/server/composer";
import fs from "node:fs/promises";
import sharp from "sharp";
import { chromium, type Browser, type Page } from "playwright";
import * as targets from "../src/server/target-process";
import * as browserSecurity from "../src/server/browser-security";
import { runtimeFixture, type RuntimeFixture } from "./helpers/runtime-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CaptureEngine } from "../src/server/capture-engine";
import type { ProjectStore } from "../src/server/project-store";
import type { RunStore } from "../src/server/run-store";
import type { LoadedProject } from "../src/shared/types";
import type { CaptureRunner } from "../src/server/capture-runner";

function project(): LoadedProject {
  return {
    root: process.cwd(),
    manifest: {
      version: 1,
      id: "lifecycle",
      name: "Lifecycle",
      repositoryRoot: ".",
      target: { kind: "web", url: "http://127.0.0.1:43123" }
    },
    scenes: [{ version: 1, id: "main", name: "Main", path: "/", steps: [] }],
    shots: [{
      version: 1,
      id: "hero",
      name: "Hero",
      sceneId: "main",
      viewport: { width: 800, height: 600 },
      frame: { kind: "viewport" },
      composition: {
        width: 800,
        height: 600,
        background: "#000000",
        padding: 0,
        radius: 0,
        shadow: false
      },
      validation: {},
      output: { filename: "hero.png", approvedDirectory: "docs/assets/photoshoot" }
    }],
    packs: []
  };
}

describe("CaptureEngine lifecycle", () => {
  it("releases the active lock when project lookup fails", async () => {
    const projects = {
      get: async () => { throw new Error("lookup failed"); }
    } as unknown as ProjectStore;
    const engine = new CaptureEngine(projects, {} as RunStore);

    await expect(engine.runShot("lifecycle", "hero")).rejects.toThrow(/lookup failed/);
    expect(engine.isRunning("lifecycle", "hero")).toBe(false);
  });

  it("releases the active lock when run-directory creation fails", async () => {
    const projects = { get: async () => project() } as unknown as ProjectStore;
    const runs = {
      createRunDirectory: async () => { throw new Error("run store unavailable"); }
    } as unknown as RunStore;
    const engine = new CaptureEngine(projects, runs);

    await expect(engine.runShot("lifecycle", "hero")).rejects.toThrow(/run store unavailable/);
    expect(engine.isRunning("lifecycle", "hero")).toBe(false);
  });
});


describe("CaptureEngine owned-resource lifecycle", () => {
  let fixture: RuntimeFixture;
  let engine: CaptureEngine;
  let close: ReturnType<typeof vi.fn>;
  let stop: ReturnType<typeof vi.fn<() => Promise<void>>>;
  let goto: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    fixture = await runtimeFixture();
    const shot = fixture.project.shots[0];
    fixture.project.shots = [shot];
    fixture.project.scenes = [{ version: 1, id: shot.sceneId, name: "Scene", path: "/", steps: [] }];
    shot.viewport = { width: 320, height: 240 }; shot.frame = { kind: "viewport" };
    shot.validation = { stableForMs: 0 }; shot.composition = { width: 320, height: 240, background: "#000000", padding: 0, radius: 0, shadow: false };
    close = vi.fn().mockResolvedValue(undefined); stop = vi.fn<() => Promise<void>>().mockResolvedValue(undefined); goto = vi.fn().mockResolvedValue(undefined);
    const page = {
      url: () => "http://127.0.0.1:4000/", on: () => undefined, goto,
      addStyleTag: async () => undefined,
      locator: () => ({ innerText: async () => "Ready" }),
      screenshot: async ({ path: destination }: { path: string }) => sharp({ create: { width: 320, height: 240, channels: 3, background: "red" } }).png().toFile(destination)
    } as unknown as Page;
    vi.spyOn(targets, "startTarget").mockResolvedValue({ url: "http://127.0.0.1:4000/", owned: true, logs: [], stop });
    vi.spyOn(chromium, "launch").mockResolvedValue({ newContext: async () => ({ grantPermissions: async () => undefined }), close } as unknown as Browser);
    vi.spyOn(browserSecurity, "installTargetNavigationGuard").mockResolvedValue(page);
    engine = new CaptureEngine({ get: async () => fixture.project } as unknown as ProjectStore, fixture.runs);
  });
  afterEach(async () => { vi.restoreAllMocks(); await fs.rm(fixture.home, { recursive: true, force: true }); });
  const run = () => engine.runShot(fixture.project.manifest.id, fixture.project.shots[0].id);
  const unlocked = () => expect(engine.isRunning(fixture.project.manifest.id, fixture.report.shotId)).toBe(false);

  it("releases the lock for an unknown shot", async () => {
    await expect(engine.runShot(fixture.project.manifest.id, "missing")).rejects.toThrow(/Unknown shot/);
    expect(engine.isRunning(fixture.project.manifest.id, "missing")).toBe(false);
  });
  it("releases the lock for a missing scene", async () => {
    fixture.project.scenes = []; await expect(run()).rejects.toThrow(/Unknown scene/); unlocked();
  });
  it.each(["target", "browser", "navigation"])("releases the lock after %s start/navigation failure", async phase => {
    if (phase === "target") vi.mocked(targets.startTarget).mockRejectedValueOnce(new Error("target-start failure"));
    if (phase === "browser") vi.mocked(chromium.launch).mockRejectedValueOnce(new Error("browser-start failure"));
    if (phase === "navigation") goto.mockRejectedValueOnce(new Error("navigation failure"));
    const report = await run(); expect(report.status).toBe("failed"); expect(report.error).toContain(phase); unlocked();
    if (phase !== "target") expect(stop).toHaveBeenCalledOnce();
    if (phase === "navigation") expect(close).toHaveBeenCalledOnce();
  });
  it("records a real child-process spawn error and releases the lock", async () => {
    vi.mocked(targets.startTarget).mockRestore();
    fixture.project.manifest.target = {
      kind: "web", url: "http://127.0.0.1:${PHOTOSHOOT_PORT}", workingDirectory: "missing-working-directory",
      startCommand: '${PHOTOSHOOT_NODE} -e "process.exit(0)"', healthTimeoutMs: 1000
    };
    const report = await run();
    expect(report.status).toBe("failed");
    expect(report.error).toMatch(/Target process failed to start.*ENOENT/);
    unlocked();
    expect((await fixture.runs.get(report.id)).status).toBe("failed");
  });
  it("persists success only after cleanup and releases the lock", async () => {
    const report = await run(); expect(report.status).toBe("passed"); unlocked();
    expect(close).toHaveBeenCalledOnce(); expect(stop).toHaveBeenCalledOnce();
    expect((await fixture.runs.get(report.id)).status).toBe("passed");
  });
  it.each(["browser", "target", "both"])("persists failed status and detail for %s cleanup failure", async failure => {
    if (failure !== "target") close.mockRejectedValueOnce(new Error("injected browser close failure"));
    if (failure !== "browser") stop.mockRejectedValueOnce(new Error("injected owned-process cleanup failure"));
    const report = await run(); expect(report.status).toBe("failed"); unlocked();
    expect(close).toHaveBeenCalledOnce(); expect(stop).toHaveBeenCalledOnce();
    const stored = JSON.parse(await fs.readFile(report.artifacts.report, "utf8"));
    expect(stored.status).toBe("failed");
    if (failure !== "target") expect(stored.error).toContain("Browser cleanup failed");
    if (failure !== "browser") expect(stored.error).toContain("Target cleanup failed");
  });
  it("releases the lock when report persistence fails after cleanup", async () => {
    vi.spyOn(fixture.runs, "save").mockRejectedValueOnce(new Error("persist failure"));
    await expect(run()).rejects.toThrow("persist failure"); unlocked();
    expect(close).toHaveBeenCalledOnce(); expect(stop).toHaveBeenCalledOnce();
  });
  it("preserves raw and framed captures when composition subsequently fails", async () => {
    vi.spyOn(composer, "composeScreenshot").mockRejectedValueOnce(new Error("composition failure"));
    const report = await run(); expect(report.status).toBe("failed"); unlocked();
    const raw = await sharp(report.artifacts.raw).raw().toBuffer();
    const framed = await sharp(report.artifacts.framed).raw().toBuffer();
    expect(raw.subarray(0, 3)).toEqual(Buffer.from([255, 0, 0]));
    expect(framed).toEqual(raw);
  });

  it("preserves runner validation and frame diagnostics when raw capture fails late", async () => {
    const partial = {
      source: "http://127.0.0.1:4000/#/ready",
      framePixels: { x: 7, y: 9, width: 100, height: 80 },
      validation: {
        passed: true,
        checks: [{ kind: "fixture", label: "Fixture ready", passed: true }]
      }
    };
    const fakeRunner: CaptureRunner = {
      kind: "web",
      currentCapture: () => partial,
      capture: async () => {
        throw new Error("raw screenshot write failed");
      },
      stop: vi.fn().mockResolvedValue(undefined)
    };
    const diagnosticEngine = new CaptureEngine(
      { get: async () => fixture.project } as unknown as ProjectStore,
      fixture.runs,
      () => fakeRunner
    );

    const report = await diagnosticEngine.runShot(
      fixture.project.manifest.id,
      fixture.project.shots[0].id
    );

    expect(report.status).toBe("failed");
    expect(report.error).toContain("raw screenshot write failed");
    expect(report.url).toBe(partial.source);
    expect(report.framePixels).toEqual(partial.framePixels);
    expect(report.validation).toEqual(partial.validation);
    expect(fakeRunner.stop).toHaveBeenCalledOnce();
  });

});
