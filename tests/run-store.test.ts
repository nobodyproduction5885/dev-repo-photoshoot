import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import type { AppPaths } from "../src/server/paths";
import { RunStore } from "../src/server/run-store";
import type { LoadedProject, RunReport } from "../src/shared/types";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

async function temporaryPaths(): Promise<AppPaths> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "repo-photoshoot-run-store-"));
  temporaryDirectories.push(home);
  return {
    home,
    workspaceFile: path.join(home, "workspace.json"),
    runsDirectory: path.join(home, "runs")
  };
}

async function reportFor(store: RunStore, id: string, startedOffset: number): Promise<RunReport> {
  const runDirectory = await store.createRunDirectory("project", "hero", id);
  return {
    id,
    projectId: "project",
    shotId: "hero",
    shotName: "Hero",
    sceneId: "home",
    startedAt: new Date(Date.UTC(2026, 7, 30, 12, 0, 0) + startedOffset).toISOString(),
    finishedAt: new Date(Date.UTC(2026, 7, 30, 12, 0, 1) + startedOffset).toISOString(),
    durationMs: 1000,
    status: "passed",
    url: "http://127.0.0.1:4000/",
    viewport: { width: 1440, height: 900 },
    framePixels: { x: 0, y: 0, width: 1440, height: 900 },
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
      final: path.join(runDirectory, "03-final.png"),
      report: path.join(runDirectory, "report.json")
    }
  };
}

describe("RunStore", () => {
  it("serializes concurrent index updates without losing runs", async () => {
    const store = new RunStore(await temporaryPaths());
    const reports = await Promise.all(Array.from({ length: 32 }, (_value, index) => reportFor(store, `run-${index}`, index)));

    await Promise.all(reports.map((report) => store.save(report)));

    const listed = await store.listReports(100);
    expect(listed).toHaveLength(32);
    expect(new Set(listed.map((report) => report.id))).toEqual(new Set(reports.map((report) => report.id)));
  });

  it("retrieves a run beyond the former 100-report lookup window", async () => {
    const paths = await temporaryPaths();
    const store = new RunStore(paths);
    const reports: RunReport[] = [];
    for (let index = 0; index < 125; index += 1) {
      const report = await reportFor(store, `historic-${index}`, index);
      await fs.writeFile(report.artifacts.report, `${JSON.stringify(report)}\n`, "utf8");
      reports.push(report);
    }
    await fs.writeFile(path.join(paths.runsDirectory, "index.json"), `${JSON.stringify({
      version: 1,
      reports: reports.map((report) => report.artifacts.report).reverse()
    })}\n`, "utf8");

    await expect(store.get("historic-0")).resolves.toMatchObject({ id: "historic-0" });
  });

  it("rebuilds a corrupt index from durable report files", async () => {
    const paths = await temporaryPaths();
    const store = new RunStore(paths);
    const report = await reportFor(store, "recover-me", 0);
    await store.save(report);
    await fs.writeFile(path.join(paths.runsDirectory, "index.json"), "not-json", "utf8");

    const recovered = await store.listReports(10);
    expect(recovered.map((item) => item.id)).toContain("recover-me");

    const index = JSON.parse(await fs.readFile(path.join(paths.runsDirectory, "index.json"), "utf8")) as { reports: string[] };
    expect(index.reports).toContain(path.resolve(report.artifacts.report));
  });

  it("removes an indexed corrupt report even when the file still exists", async () => {
    const paths = await temporaryPaths();
    const store = new RunStore(paths);
    const valid = await reportFor(store, "valid-report", 0);
    await store.save(valid);

    const corruptDirectory = await store.createRunDirectory("project", "hero", "corrupt-report");
    const corruptReport = path.join(corruptDirectory, "report.json");
    await fs.writeFile(corruptReport, "not-json", "utf8");
    await fs.writeFile(path.join(paths.runsDirectory, "index.json"), `${JSON.stringify({
      version: 1,
      reports: [corruptReport, valid.artifacts.report]
    })}\n`, "utf8");

    await expect(store.listReports(10)).resolves.toMatchObject([{ id: "valid-report" }]);
    const repaired = JSON.parse(await fs.readFile(path.join(paths.runsDirectory, "index.json"), "utf8")) as { reports: string[] };
    expect(repaired.reports).toEqual([path.resolve(valid.artifacts.report)]);
    await expect(fs.stat(corruptReport)).resolves.toBeTruthy();
  });

  it("writes portable approval metadata and copies the approved asset", async () => {
    const paths = await temporaryPaths();
    const store = new RunStore(paths);
    const report = await reportFor(store, "approve-me", 0);
    await fs.writeFile(report.artifacts.final, "png-placeholder", "utf8");
    await store.save(report);

    const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), "repo-photoshoot-project-"));
    temporaryDirectories.push(projectRoot);
    const project: LoadedProject = {
      root: projectRoot,
      manifest: {
        version: 1,
        id: "project",
        name: "Project",
        repositoryRoot: ".",
        target: { kind: "web", url: "http://127.0.0.1:4000" }
      },
      scenes: [],
      shots: [{
        version: 1,
        id: "hero",
        name: "Hero",
        sceneId: "home",
        viewport: { width: 1440, height: 900 },
        frame: { kind: "viewport" },
        composition: {
          width: 1600,
          height: 900,
          background: "#000000",
          padding: 0,
          radius: 0,
          shadow: false
        },
        validation: {},
        output: {
          filename: "hero.png",
          approvedDirectory: "docs/assets/photoshoot"
        }
      }],
      packs: []
    };

    const destination = await store.approve(project, report);
    expect(await fs.readFile(destination, "utf8")).toBe("png-placeholder");

    const metadataPath = path.join(projectRoot, ".photoshoot", "approved", "hero.json");
    const metadataText = await fs.readFile(metadataPath, "utf8");
    const metadata = JSON.parse(metadataText) as Record<string, unknown>;
    expect(metadata.destination).toBe("docs/assets/photoshoot/hero.png");
    expect(metadata.sourceArtifact).toBe("03-final.png");
    expect(metadataText).not.toContain(paths.home);
    expect(metadataText).not.toContain(projectRoot);
  });

  it("rejects a report path outside the configured run store", async () => {
    const paths = await temporaryPaths();
    const store = new RunStore(paths);
    const report = await reportFor(store, "escape", 0);
    report.artifacts.report = path.join(paths.home, "outside.json");

    await expect(store.save(report)).rejects.toThrow(/escapes the run store/i);
  });
});
