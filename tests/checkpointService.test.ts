import { afterEach, describe, expect, it, vi } from "vitest";
import { CheckpointService } from "../src/server/checkpoint-service";
import type { LoadedProject, RunReport } from "../src/shared/types";

function report(): RunReport {
  return {
    id: "run-1",
    projectId: "asset-forge",
    shotId: "studio-after-save",
    shotName: "Studio after save",
    sceneId: "external-native",
    startedAt: "2026-10-06T00:00:00.000Z",
    finishedAt: "2026-10-06T00:00:01.000Z",
    durationMs: 1000,
    status: "passed",
    url: "windows:asset-forge.exe/Tauri Window",
    viewport: { width: 1500, height: 1000 },
    framePixels: { x: 0, y: 0, width: 1500, height: 1000 },
    validation: { passed: true, checks: [] },
    comparison: {
      baselineExists: true,
      changedPixels: 0,
      totalPixels: 1500000,
      changedRatio: 0,
      threshold: 0.005,
      passed: true
    },
    artifacts: {
      runDirectory: "run",
      raw: "raw.png",
      framed: "framed.png",
      final: "final.png",
      report: "report.json"
    }
  };
}

function windowsProject(): LoadedProject {
  return {
    root: "C:/fixture",
    manifest: {
      version: 1,
      id: "asset-forge",
      name: "Asset Forge",
      repositoryRoot: ".",
      target: {
        kind: "windows",
        selector: { executable: "asset-forge.exe", windowClass: "Tauri Window" }
      }
    },
    scenes: [{ version: 1, id: "external-native", name: "External native state", path: "", steps: [] }],
    shots: [{
      version: 1,
      id: "studio-after-save",
      name: "Studio after save",
      sceneId: "external-native",
      viewport: { width: 1500, height: 1000 },
      frame: { kind: "viewport" },
      composition: { width: 1500, height: 1000, background: "#000000", padding: 0, radius: 0, shadow: false },
      validation: {},
      output: { filename: "studio-after-save.png", approvedDirectory: "docs/assets" }
    }],
    packs: []
  };
}

describe("external checkpoint service", () => {
  const services: CheckpointService[] = [];
  afterEach(() => services.splice(0).forEach(service => service.close()));

  it("binds caller-owned native sessions to the existing runShot authority", async () => {
    const project = windowsProject();
    const projects = { get: vi.fn().mockResolvedValue(project) };
    const capture = { runShot: vi.fn().mockResolvedValue(report()) };
    const service = new CheckpointService(projects as never, capture as never, () => Date.parse("2026-10-06T00:00:00.000Z"));
    services.push(service);

    await expect(service.start({
      sessionId: "asset-forge-run-001",
      projectId: "asset-forge",
      targetMode: "native-reviewed-window"
    })).resolves.toMatchObject({
      schemaVersion: 1,
      sessionId: "asset-forge-run-001",
      projectId: "asset-forge"
    });

    await expect(service.captureCheckpoint("asset-forge-run-001", {
      checkpoint: "studio-after-save",
      shotId: "studio-after-save"
    })).resolves.toMatchObject({
      schemaVersion: 1,
      checkpoint: "studio-after-save",
      sequence: 1,
      report: { id: "run-1", status: "passed" }
    });
    expect(capture.runShot).toHaveBeenCalledWith("asset-forge", "studio-after-save");

    expect(service.stop("asset-forge-run-001")).toEqual({
      stopped: true,
      sessionId: "asset-forge-run-001",
      projectId: "asset-forge",
      checkpointsCaptured: 1
    });
  });

  it("rejects web projects, unknown fields, duplicate sessions, and unknown shots", async () => {
    const native = windowsProject();
    const web = structuredClone(native);
    web.manifest.id = "web-project";
    web.manifest.target = { kind: "web", url: "http://127.0.0.1:4000" };
    const projects = {
      get: vi.fn(async (id: string) => id === "web-project" ? web : native)
    };
    const capture = { runShot: vi.fn().mockResolvedValue(report()) };
    const service = new CheckpointService(projects as never, capture as never);
    services.push(service);

    await expect(service.start({
      sessionId: "web-run",
      projectId: "web-project",
      targetMode: "native-reviewed-window"
    })).rejects.toThrow(/Windows project/);

    await expect(service.start({
      sessionId: "native-run",
      projectId: "asset-forge",
      targetMode: "native-reviewed-window",
      extra: true
    })).rejects.toThrow(/unsupported fields/);

    await service.start({
      sessionId: "native-run",
      projectId: "asset-forge",
      targetMode: "native-reviewed-window"
    });
    await expect(service.start({
      sessionId: "native-run",
      projectId: "asset-forge",
      targetMode: "native-reviewed-window"
    })).rejects.toThrow(/already exists/);

    await expect(service.captureCheckpoint("native-run", {
      checkpoint: "missing",
      shotId: "missing"
    })).rejects.toThrow(/Unknown checkpoint shot/);
    expect(capture.runShot).not.toHaveBeenCalled();
  });

  it("never approves a run and keeps approval outside checkpoint execution", async () => {
    const project = windowsProject();
    const projects = { get: vi.fn().mockResolvedValue(project) };
    const capture = { runShot: vi.fn().mockResolvedValue({ ...report(), status: "changed" }) };
    const service = new CheckpointService(projects as never, capture as never);
    services.push(service);
    await service.start({ sessionId: "changed-run", projectId: "asset-forge", targetMode: "native-reviewed-window" });

    const result = await service.captureCheckpoint("changed-run", {
      checkpoint: "studio-after-save",
      shotId: "studio-after-save"
    });
    expect(result.report.status).toBe("changed");
    expect(result).not.toHaveProperty("approved");
  });
});
