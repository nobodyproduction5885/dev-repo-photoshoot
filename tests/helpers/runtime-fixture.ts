import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { RunStore } from "../../src/server/run-store";
import { WorkspaceRegistry } from "../../src/server/workspace";
import { ProjectStore } from "../../src/server/project-store";
import type { LoadedProject, RunReport } from "../../src/shared/types";

export async function runtimeFixture(hiddenDirectories = false) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "photoshoot-boundary-"));
  const root = path.join(home, hiddenDirectories ? ".repository" : "repository");
  await fs.cp(path.resolve("examples/demo-repo"), root, { recursive: true });
  const paths = { home, workspaceFile: path.join(home, "workspace.json"), runsDirectory: path.join(home, hiddenDirectories ? ".runs" : "runs") };
  const runs = new RunStore(paths);
  const workspace = new WorkspaceRegistry(paths);
  await workspace.register(root);
  const projects = new ProjectStore(workspace, runs);
  const project = await projects.loadByRoot(root);
  const shot = project.shots[0];
  const runDirectory = await runs.createRunDirectory(project.manifest.id, shot.id, "boundary-run");
  const report: RunReport = {
    id: "boundary-run", projectId: project.manifest.id, shotId: shot.id, shotName: shot.name, sceneId: shot.sceneId,
    startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), durationMs: 1, status: "passed", url: "http://127.0.0.1:4000/",
    viewport: shot.viewport, framePixels: { x: 0, y: 0, width: 2, height: 2 }, validation: { passed: true, checks: [] },
    comparison: { baselineExists: false, changedPixels: 0, totalPixels: 4, changedRatio: 0, threshold: 0.005, passed: true },
    artifacts: { runDirectory, raw: path.join(runDirectory, "01-raw.png"), framed: path.join(runDirectory, "02-framed.png"), final: path.join(runDirectory, "03-final.png"), diff: path.join(runDirectory, "04-diff.png"), report: path.join(runDirectory, "report.json") }
  };
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer();
  for (const kind of ["raw", "framed", "final", "diff"] as const) await fs.writeFile(report.artifacts[kind]!, png);
  await runs.save(report);
  return { home, root, paths, runs, workspace, projects, project, report, png };
}
export type RuntimeFixture = Awaited<ReturnType<typeof runtimeFixture>>;
