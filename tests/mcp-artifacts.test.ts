import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PNG } from "pngjs";
import type { RunReport } from "../src/shared/types";
import { mcpRunArtifact, mcpRunView } from "../src/server/mcp-artifacts";
import { RunStore } from "../src/server/run-store";

const roots: string[] = [];

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "photoshoot-mcp-artifact-"));
  roots.push(root);
  const runs = new RunStore({
    home: root,
    workspaceFile: path.join(root, "workspace.json"),
    runsDirectory: path.join(root, "runs")
  });
  const runDirectory = await runs.createRunDirectory("project", "shot", "run-1");
  const artifacts = {
    runDirectory,
    raw: path.join(runDirectory, "01-raw.png"),
    framed: path.join(runDirectory, "02-framed.png"),
    final: path.join(runDirectory, "03-final.png"),
    diff: path.join(runDirectory, "04-diff.png"),
    report: path.join(runDirectory, "report.json")
  };
  const png = new PNG({ width: 2, height: 1 });
  png.data.set([1, 2, 3, 255, 4, 5, 6, 255]);
  const bytes = PNG.sync.write(png);
  await Promise.all([
    fs.writeFile(artifacts.raw, bytes),
    fs.writeFile(artifacts.framed, bytes),
    fs.writeFile(artifacts.final, bytes),
    fs.writeFile(artifacts.diff, bytes)
  ]);
  const report: RunReport = {
    id: "run-1",
    projectId: "project",
    shotId: "shot",
    shotName: "Shot",
    sceneId: "scene",
    startedAt: new Date(0).toISOString(),
    finishedAt: new Date(1000).toISOString(),
    durationMs: 1000,
    status: "changed",
    url: "windows:fixture.exe/Fixture",
    viewport: { width: 2, height: 1 },
    framePixels: { x: 0, y: 0, width: 2, height: 1 },
    validation: { passed: true, checks: [] },
    comparison: {
      baselineExists: true,
      changedPixels: 1,
      totalPixels: 2,
      changedRatio: 0.5,
      threshold: 0.005,
      passed: false,
      diffPath: artifacts.diff
    },
    artifacts
  };
  await runs.save(report);
  return { root, runs, report, artifacts, bytes };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })));
});

describe("bounded MCP run artifacts", () => {
  it("returns a portable run view with exact bounded artifact metadata", async () => {
    const { root, runs, bytes } = await fixture();
    const view = await mcpRunView(runs, "run-1");
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain(root);
    expect(view.report).not.toHaveProperty("artifacts");
    expect(view.report.comparison).not.toHaveProperty("diffPath");

    const final = view.artifacts.find(item => item.kind === "final");
    expect(final).toMatchObject({
      runId: "run-1",
      kind: "final",
      available: true,
      retrievable: true,
      mimeType: "image/png",
      bytes: bytes.length
    });
    expect(final?.sha256).toBe(crypto.createHash("sha256").update(bytes).digest("hex"));

    const report = view.artifacts.find(item => item.kind === "report");
    expect(report).toMatchObject({
      runId: "run-1",
      kind: "report",
      available: true,
      retrievable: true,
      mimeType: "application/json"
    });
  });

  it("returns exact bytes only for an explicitly requested owned artifact", async () => {
    const { runs, bytes } = await fixture();
    const artifact = await mcpRunArtifact(runs, "run-1", "final");
    expect(artifact.data).toEqual(bytes);
    expect(artifact.metadata.sha256).toBe(crypto.createHash("sha256").update(bytes).digest("hex"));
    expect(artifact.metadata.mimeType).toBe("image/png");
    await expect(mcpRunArtifact(runs, "run-1", "arbitrary-path")).rejects.toMatchObject({
      code: "INVALID_ARTIFACT_KIND"
    });
  });

  it("refuses artifacts that exceed the bounded MCP transfer limit", async () => {
    const { runs, artifacts, report } = await fixture();
    await fs.writeFile(artifacts.report, JSON.stringify({
      ...report,
      error: "x".repeat(2 * 1024 * 1024)
    }));
    await expect(mcpRunArtifact(runs, "run-1", "report")).rejects.toMatchObject({
      code: "ARTIFACT_TOO_LARGE"
    });
    const view = await mcpRunView(runs, "run-1");
    expect(view.artifacts.find(item => item.kind === "report")).toMatchObject({
      available: true,
      retrievable: false
    });
    expect(view.artifacts.find(item => item.kind === "report")?.bytes).toBeGreaterThan(2 * 1024 * 1024);
  });

  it("refuses report metadata that points outside the owned run store", async () => {
    const { root, runs, artifacts, report } = await fixture();
    const outside = path.join(root, "not-owned.png");
    await fs.writeFile(outside, PNG.sync.write(new PNG({ width: 1, height: 1 })));
    await fs.writeFile(artifacts.report, JSON.stringify({
      ...report,
      artifacts: { ...report.artifacts, final: outside }
    }, null, 2));

    await expect(mcpRunArtifact(runs, "run-1", "final")).rejects.toMatchObject({
      code: "INVALID_ARTIFACT_PATH"
    });
  });

  it("refuses mismatched artifact content types", async () => {
    const { runs, artifacts } = await fixture();
    await fs.writeFile(artifacts.final, JSON.stringify({ not: "png" }));
    await expect(mcpRunArtifact(runs, "run-1", "final")).rejects.toMatchObject({
      code: "ARTIFACT_TYPE_MISMATCH"
    });
  });
});
