import path from "node:path";
import fs from "node:fs/promises";
import type { Dirent } from "node:fs";
import type { LoadedProject, RunReport, RunSummary } from "../shared/types.js";
import { runArtifactUrl, type RunArtifactKind } from "../shared/urls.js";
import { pathExists, readJson, writeJson } from "./json.js";
import type { AppPaths } from "./paths.js";
import { getAppPaths } from "./paths.js";
import { resolveInsideReal } from "./contained-path.js";
import { HttpError } from "./errors.js";
import { writeApprovedRun, type ApprovalExpectation } from "./approval-write.js";

interface RunIndex { version: 1; reports: string[]; }
interface LoadedReport { filename: string; report: RunReport; }
const INDEX_LIMIT = 1000;
const EMPTY_INDEX: RunIndex = { version: 1, reports: [] };
function pathKey(value: string): string { const resolved = path.resolve(value); return process.platform === "win32" ? resolved.toLowerCase() : resolved; }
function uniqueResolved(values: string[]): string[] {
  const seen = new Set<string>(), result: string[] = [];
  for (const value of values) { const resolved = path.resolve(value), key = pathKey(resolved); if (seen.has(key)) continue; seen.add(key); result.push(resolved); }
  return result;
}
function samePaths(left: string[], right: string[]) { return left.length === right.length && left.every((value, index) => pathKey(value) === pathKey(right[index] ?? "")); }
function reportTime(report: RunReport) { const time = Date.parse(report.startedAt); return Number.isFinite(time) ? time : 0; }

/** The sole run index, artifact resolver and approved-image writer. */
export class RunStore {
  private readonly indexFile: string;
  private initialization?: Promise<void>;
  private indexWrites: Promise<void> = Promise.resolve();
  private readonly approvalLocks = new Set<string>();
  constructor(public readonly paths: AppPaths = getAppPaths()) { this.indexFile = path.join(paths.runsDirectory, "index.json"); }
  isBusy() { return this.approvalLocks.size > 0; }
  initialize(): Promise<void> {
    if (!this.initialization) this.initialization = (async () => {
      await fs.mkdir(this.paths.runsDirectory, { recursive: true });
      if (!(await pathExists(this.indexFile))) await writeJson(await this.assertRunPath(this.indexFile), EMPTY_INDEX);
    })().catch(error => { this.initialization = undefined; throw error; });
    return this.initialization;
  }
  async createRunDirectory(projectId: string, shotId: string, runId: string): Promise<string> {
    await this.initialize();
    const directory = await resolveInsideReal(this.paths.runsDirectory, path.join(projectId, shotId, runId));
    await fs.mkdir(directory, { recursive: true });
    return resolveInsideReal(this.paths.runsDirectory, path.relative(this.paths.runsDirectory, directory));
  }
  async save(report: RunReport): Promise<void> {
    await this.initialize();
    const reportPath = await this.assertRunPath(report.artifacts.report);
    await this.assertRunPath(report.artifacts.runDirectory);
    await writeJson(reportPath, report);
    await this.mutateIndex(index => ({ version: 1, reports: uniqueResolved([reportPath, ...index.reports]).slice(0, INDEX_LIMIT) }));
  }
  async get(runId: string): Promise<RunReport> {
    const report = (await this.loadAllReports()).find(item => item.report.id === runId)?.report;
    if (!report) throw new HttpError(`Unknown run: ${runId}`, 404, "ARTIFACT_NOT_FOUND");
    return report;
  }
  async artifactPath(runId: string, kind: RunArtifactKind): Promise<string | undefined> {
    const loaded = (await this.loadAllReports()).find(item => item.report.id === runId);
    if (!loaded) throw new HttpError(`Unknown run: ${runId}`, 404, "ARTIFACT_NOT_FOUND");
    const candidate = loaded.report.artifacts[kind]; if (!candidate) return undefined;
    const safe = await this.assertRunPath(candidate);
    const names: Record<RunArtifactKind, string> = { raw: "01-raw.png", framed: "02-framed.png", final: "03-final.png", diff: "04-diff.png", report: "report.json" };
    const expected = await this.assertRunPath(path.join(path.dirname(loaded.filename), names[kind]));
    if (pathKey(safe) !== pathKey(expected)) throw new HttpError("Artifact metadata does not identify this run's known artifact.", 403, "INVALID_ARTIFACT_PATH");
    return safe;
  }
  async listReports(limit = 100): Promise<RunReport[]> {
    const maximum = Math.max(0, Math.min(INDEX_LIMIT, Math.trunc(limit)));
    return maximum === 0 ? [] : (await this.loadAllReports()).slice(0, maximum).map(item => item.report);
  }
  async summaries(limit = 50): Promise<RunSummary[]> {
    return (await this.listReports(limit)).map(report => ({ id: report.id, projectId: report.projectId, shotId: report.shotId, shotName: report.shotName, startedAt: report.startedAt,
      status: report.status, changedRatio: report.comparison.changedRatio, finalUrl: runArtifactUrl(report.id, "final"), baselineUrl: undefined,
      diffUrl: report.artifacts.diff ? runArtifactUrl(report.id, "diff") : undefined, reportUrl: runArtifactUrl(report.id, "report") }));
  }
  async latestForProject(projectId: string): Promise<RunReport | undefined> { return (await this.loadAllReports()).find(item => item.report.projectId === projectId)?.report; }
  async approve(project: LoadedProject, report: RunReport, expectation: ApprovalExpectation = {}): Promise<string> {
    if (report.status === "failed") throw new Error("Failed captures cannot be approved.");
    if (report.projectId !== project.manifest.id) throw new Error("Run does not belong to the selected project.");
    const stored = await this.get(report.id), shot = project.shots.find(candidate => candidate.id === stored.shotId);
    if (!shot) throw new Error(`Shot '${stored.shotId}' no longer exists.`);
    const destination = await resolveInsideReal(project.root, path.join(shot.output.approvedDirectory, shot.output.filename)), key = pathKey(destination);
    if (this.approvalLocks.has(key)) throw new HttpError("Another approval owns this output.", 409, "APPROVAL_BUSY");
    this.approvalLocks.add(key);
    try {
      const source = await this.artifactPath(stored.id, "final");
      if (!source || !(await pathExists(source))) throw new Error("Run final artifact is missing.");
      return await writeApprovedRun(project, stored, source, expectation);
    } finally { this.approvalLocks.delete(key); }
  }
  private async assertRunPath(candidate: string): Promise<string> {
    try { return await resolveInsideReal(this.paths.runsDirectory, path.relative(path.resolve(this.paths.runsDirectory), path.resolve(candidate))); }
    catch (error) { throw new HttpError(`Run artifact path escapes the run store: ${candidate}. ${String(error)}`, 403, "INVALID_ARTIFACT_PATH"); }
  }
  private async readIndex(): Promise<RunIndex> {
    try {
      const value = await readJson<RunIndex>(await this.assertRunPath(this.indexFile));
      if (value.version !== 1 || !Array.isArray(value.reports)) return EMPTY_INDEX;
      return { version: 1, reports: value.reports.filter((item): item is string => typeof item === "string").map(item => path.resolve(item)) };
    } catch { return EMPTY_INDEX; }
  }
  private mutateIndex(transform: (index: RunIndex) => RunIndex | Promise<RunIndex>): Promise<void> {
    const operation = this.indexWrites.then(async () => {
      const current = await this.readIndex(), next = await transform(current);
      await writeJson(await this.assertRunPath(this.indexFile), { version: 1, reports: uniqueResolved(next.reports).slice(0, INDEX_LIMIT) } satisfies RunIndex);
    });
    this.indexWrites = operation.catch(() => undefined); return operation;
  }
  private async discoverReportFiles(): Promise<string[]> {
    await this.initialize(); const reports: string[] = [], pending = [path.resolve(this.paths.runsDirectory)];
    while (pending.length) {
      const directory = pending.pop()!; let entries: Dirent[];
      try { entries = await fs.readdir(await this.assertRunPath(directory), { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const filename = path.join(directory, entry.name);
        if (entry.isDirectory()) pending.push(filename); else if (entry.isFile() && entry.name === "report.json") reports.push(filename);
      }
    }
    return reports;
  }
  private async loadReport(filename: string): Promise<LoadedReport | undefined> {
    try {
      const safe = await this.assertRunPath(filename), report = await readJson<RunReport>(safe);
      if (!report || typeof report.id !== "string" || typeof report.startedAt !== "string") return undefined;
      return { filename: safe, report };
    } catch { return undefined; }
  }
  private async loadAllReports(): Promise<LoadedReport[]> {
    await this.initialize(); await this.indexWrites;
    const index = await this.readIndex(), discovered = await this.discoverReportFiles();
    const candidates = uniqueResolved([...index.reports, ...discovered]);
    const loaded = (await Promise.all(candidates.map(filename => this.loadReport(filename)))).filter((item): item is LoadedReport => Boolean(item)).sort((left, right) => reportTime(right.report) - reportTime(left.report) || right.report.id.localeCompare(left.report.id));
    const repaired = uniqueResolved(loaded.map(item => item.filename)).slice(0, INDEX_LIMIT);
    if (!samePaths(index.reports.slice(0, INDEX_LIMIT), repaired)) await this.mutateIndex(async current => {
      const repairedKeys = new Set(repaired.map(pathKey));
      const stillPresent = await Promise.all(current.reports.map(async filename => {
        let safe: string; try { safe = await this.assertRunPath(filename); } catch { return undefined; }
        if (repairedKeys.has(pathKey(safe))) return safe;
        return (await this.loadReport(safe))?.filename;
      }));
      return { version: 1, reports: uniqueResolved([...repaired, ...stillPresent.filter((item): item is string => Boolean(item))]).slice(0, INDEX_LIMIT) };
    });
    return loaded;
  }
}
