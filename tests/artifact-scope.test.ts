import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { RunStore } from "../src/server/run-store";
import type { AppPaths } from "../src/server/paths";
import type { RunReport } from "../src/shared/types";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

async function paths(): Promise<AppPaths> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "repo-photoshoot-artifacts-"));
  temporaryDirectories.push(home);
  return {
    home,
    workspaceFile: path.join(home, "workspace.json"),
    runsDirectory: path.join(home, "runs")
  };
}

function report(runDirectory: string, final: string): RunReport {
  return {
    id: "artifact-run",
    projectId: "project",
    shotId: "hero",
    shotName: "Hero",
    sceneId: "main",
    startedAt: "2026-09-07T12:00:00.000Z",
    finishedAt: "2026-09-07T12:00:01.000Z",
    durationMs: 1000,
    status: "passed",
    url: "http://127.0.0.1:4000/",
    viewport: { width: 800, height: 600 },
    framePixels: { x: 0, y: 0, width: 800, height: 600 },
    validation: { passed: true, checks: [] },
    comparison: {
      baselineExists: false,
      changedPixels: 0,
      totalPixels: 0,
      changedRatio: 0,
      threshold: 0.005,
      passed: true
    },
    artifacts: {
      runDirectory,
      raw: path.join(runDirectory, "01-raw.png"),
      framed: path.join(runDirectory, "02-framed.png"),
      final,
      report: path.join(runDirectory, "report.json")
    }
  };
}

describe("scoped run artifacts", () => {
  it("returns a known run artifact inside the run store", async () => {
    const store = new RunStore(await paths());
    const runDirectory = await store.createRunDirectory("project", "hero", "artifact-run");
    const final = path.join(runDirectory, "03-final.png");
    await fs.writeFile(final, "png-placeholder", "utf8");
    await store.save(report(runDirectory, final));

    await expect(store.artifactPath("artifact-run", "final")).resolves.toBe(path.resolve(final));
  });

  it("rejects a tampered report that points an artifact outside the run store", async () => {
    const appPaths = await paths();
    const store = new RunStore(appPaths);
    const runDirectory = await store.createRunDirectory("project", "hero", "artifact-run");
    const outside = path.join(appPaths.home, "secret.txt");
    await fs.writeFile(outside, "secret", "utf8");
    await store.save(report(runDirectory, outside));

    await expect(store.artifactPath("artifact-run", "final")).rejects.toThrow(/escapes the run store/i);
  });
});
