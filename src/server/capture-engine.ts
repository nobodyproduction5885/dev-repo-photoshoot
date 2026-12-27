import path from "node:path";
import fs from "node:fs/promises";
import sharp from "sharp";
import { nanoid } from "nanoid";
import type { LoadedProject, RunArtifactPaths, RunReport, ShotManifest, ValidationResult } from "../shared/types.js";
import { fallbackFrame, type PixelRect } from "../shared/frame.js";
import { resolveInsideReal } from "./contained-path.js";
import { compareImages } from "./comparison.js";
import { composeScreenshot, createErrorArtwork } from "./composer.js";
import { readGitCommit } from "./git.js";
import { RunStore } from "./run-store.js";
import { ProjectStore } from "./project-store.js";
import { pathExists } from "./json.js";
import type { CaptureRunner, CaptureRunnerFactory } from "./capture-runner.js";
import { WebCaptureRunner } from "./web-capture-runner.js";
import { WindowsCaptureRunner } from "./windows-capture-runner.js";
import { WindowsTargets } from "./windows-targets.js";
import { makeProvenance, recipeFingerprint } from "./asset-provenance.js";

function safeFilename(value: string): string { return value.replace(/[^a-zA-Z0-9._-]+/g, "-"); }
async function baselinePath(project: LoadedProject, shot: ShotManifest): Promise<string> { return resolveInsideReal(project.root, path.join(shot.output.approvedDirectory, shot.output.filename)); }
function emptyComparison() { return { baselineExists: false, changedPixels: 0, totalPixels: 0, changedRatio: 0, threshold: 0.005, passed: true }; }
async function safeCommit(root: string): Promise<string | undefined> { try { return await readGitCommit(root); } catch { return undefined; } }

/** The single composition/comparison/run pipeline for owned and external captures. */
export class CaptureEngine {
  private readonly active = new Set<string>();
  readonly windows: WindowsTargets;
  private readonly runnerFactory: CaptureRunnerFactory;
  constructor(private readonly projects: ProjectStore, private readonly runs: RunStore, runnerFactory?: CaptureRunnerFactory) {
    this.windows = new WindowsTargets(projects);
    this.runnerFactory = runnerFactory ?? (project => project.manifest.target.kind === "windows" ? new WindowsCaptureRunner(this.windows) : new WebCaptureRunner());
  }
  runShot(projectId: string, shotId: string): Promise<RunReport> { return this.execute(projectId, shotId); }
  /** Internal adapter seam. HTTP callers cannot supply a runner or executable. */
  runExternalFrame(projectId: string, shotId: string, runner: CaptureRunner, expectedRecipe: string): Promise<RunReport> {
    return this.execute(projectId, shotId, { runner, expectedRecipe });
  }
  private async execute(projectId: string, shotId: string, external?: { runner: CaptureRunner; expectedRecipe: string }): Promise<RunReport> {
    const lock = `${projectId}:${shotId}`;
    if (this.active.has(lock)) throw new Error(`Shot '${shotId}' is already running.`);
    this.active.add(lock);
    try {
      const project = await this.projects.get(projectId);
      const shot = project.shots.find(s => s.id === shotId); if (!shot) throw new Error(`Unknown shot: ${shotId}`);
      const scene = project.scenes.find(s => s.id === shot.sceneId); if (!scene) throw new Error(`Unknown scene: ${shot.sceneId}`);
      if (external && (project.manifest.target.kind !== "web" || recipeFingerprint(project, shot) !== external.expectedRecipe)) throw new Error("External frame recipe changed; prepare the checkpoint again.");
      const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${safeFilename(shot.id)}-${nanoid(6)}`;
      const started = Date.now(), startedAt = new Date(started).toISOString();
      const runDirectory = await this.runs.createRunDirectory(projectId, shotId, runId);
      const artifacts: RunArtifactPaths = { runDirectory, raw: path.join(runDirectory, "01-raw.png"), framed: path.join(runDirectory, "02-framed.png"), final: path.join(runDirectory, "03-final.png"), diff: path.join(runDirectory, "04-diff.png"), report: path.join(runDirectory, "report.json") };
      let runner: CaptureRunner | undefined;
      let currentSource = "";
      let framePixels: PixelRect = fallbackFrame(shot.frame, shot.viewport);
      let validation: ValidationResult = { passed: false, checks: [] };
      let report: RunReport;
      try {
        runner = external?.runner ?? this.runnerFactory(project);
        const captured = await runner.capture({ project, scene, shot, rawPath: artifacts.raw });
        currentSource = captured.source; framePixels = captured.framePixels; validation = captured.validation;
        await fs.writeFile(artifacts.framed, await sharp(await fs.readFile(artifacts.raw)).extract({ left: framePixels.x, top: framePixels.y, width: framePixels.width, height: framePixels.height }).png({ compressionLevel: 9 }).toBuffer());
        await composeScreenshot(artifacts.framed, artifacts.final, shot.composition, currentSource);
        const comparison = await compareImages(await baselinePath(project, shot), artifacts.final, artifacts.diff!, 0.005);
        if (!comparison.baselineExists) artifacts.diff = undefined;
        const current = await this.projects.get(projectId), currentShot = current.shots.find(s => s.id === shotId);
        if (!currentShot || recipeFingerprint(current, currentShot) !== recipeFingerprint(project, shot)) throw new Error("Recipe changed during capture; recapture before approval.");
        const commit = await safeCommit(project.root), finished = Date.now();
        report = { id: runId, projectId, shotId, shotName: shot.name, sceneId: scene.id, startedAt, finishedAt: new Date(finished).toISOString(), durationMs: finished - started,
          status: !validation.passed ? "failed" : comparison.passed ? "passed" : "changed", commit, url: currentSource, viewport: shot.viewport, framePixels, validation, comparison, artifacts,
          provenance: await makeProvenance(project, shot, artifacts.final, commit, external ? "external-page" : "runner") };
      } catch (error) {
        const partial = runner?.currentCapture();
        currentSource = partial?.source || currentSource; framePixels = partial?.framePixels ?? framePixels; validation = partial?.validation ?? validation;
        const message = error instanceof Error ? error.message : String(error);
        if (!(await pathExists(artifacts.final))) await createErrorArtwork(artifacts.final, shot.composition.width, shot.composition.height, message).catch(() => undefined);
        if (!external && project.manifest.target.kind === "web" && !(await pathExists(artifacts.raw))) await fs.copyFile(artifacts.final, artifacts.raw).catch(() => undefined);
        if (!external && project.manifest.target.kind === "web" && !(await pathExists(artifacts.framed))) await fs.copyFile(artifacts.final, artifacts.framed).catch(() => undefined);
        artifacts.diff = undefined; const finished = Date.now();
        report = { id: runId, projectId, shotId, shotName: shot.name, sceneId: scene.id, startedAt, finishedAt: new Date(finished).toISOString(), durationMs: finished - started, status: "failed", commit: await safeCommit(project.root), url: currentSource, viewport: shot.viewport, framePixels, validation, comparison: emptyComparison(), artifacts, error: message };
      }
      if (runner) {
        try { await runner.stop(); }
        catch (error) { const finished = Date.now(); report = { ...report, status: "failed", finishedAt: new Date(finished).toISOString(), durationMs: finished - started, error: [report.error, error instanceof Error ? error.message : String(error)].filter(Boolean).join("\n") }; }
      }
      await this.runs.save(report); return report;
    } finally { this.active.delete(lock); }
  }
  async runPack(projectId: string, packId: string): Promise<RunReport[]> {
    const project = await this.projects.get(projectId), pack = project.packs.find(p => p.id === packId);
    if (!pack) throw new Error(`Unknown pack: ${packId}`);
    const reports: RunReport[] = [];
    for (const shotId of pack.shotIds) reports.push(await this.runShot(projectId, shotId));
    return reports;
  }
  isRunning(projectId: string, shotId: string): boolean { return this.active.has(`${projectId}:${shotId}`); }
  isBusy(): boolean { return this.active.size > 0; }
}
