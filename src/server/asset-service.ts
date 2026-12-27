import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import type { ProjectStore } from "./project-store.js";
import type { CaptureEngine } from "./capture-engine.js";
import type { RunStore } from "./run-store.js";
import type { CaptureSet } from "../shared/assets.js";
import type { RecordingSavePreview } from "../shared/recording.js";
import type { ShotManifest } from "../shared/types.js";
import { listPresentationProfiles, resolvePresentation } from "../shared/presentation-profiles.js";
import { shotManifestSchema, packManifestSchema } from "../shared/schema.js";
import { configurationFiles, fileRevision, validateRecordingFiles, applyRecordingFiles } from "./recorder-save.js";
import { fingerprint } from "./fingerprint.js";
import { recipeFingerprint, configurationFingerprint, imageIdentity } from "./asset-provenance.js";
import { resolveInsideReal } from "./contained-path.js";
import { writeJson, readJson } from "./json.js";
import { HttpError } from "./errors.js";

const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const requireId = (value: string) => id.parse(value);
const hashFile = async (filename: string): Promise<string | null> => {
  try { return createHash("sha256").update(await fs.readFile(filename)).digest("hex"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
};
interface Review { projectId: string; root: string; expiresAt: number; preview: RecordingSavePreview; }

/** Grouping and provenance over the existing run store, composer and approval owner. */
export class AssetService {
  private readonly reviews = new Map<string, Review>();
  private readonly busy = new Set<string>();
  constructor(private readonly projects: ProjectStore, private readonly runs: RunStore, private readonly capture: CaptureEngine) {}
  profiles() { return listPresentationProfiles(); }
  isBusy() { return this.busy.size > 0; }
  close() { this.reviews.clear(); }
  async preview(value: unknown) {
    const a = z.object({ projectId: id, profileId: z.string().max(80).optional(), shotIds: z.array(id).min(1).max(60).optional(), overrides: z.record(z.string(), z.unknown()).optional(), edits: z.array(shotManifestSchema).max(60).optional(), pack: packManifestSchema.optional() }).strict().parse(value);
    for (const [key, review] of this.reviews) if (review.expiresAt <= Date.now()) this.reviews.delete(key);
    if (this.reviews.size >= 8) throw new HttpError("Finish or expire a prior authoring review.", 429, "REVIEW_LIMIT");
    const project = await this.projects.get(a.projectId), current = await configurationFiles(project.root), changed = new Map<string, ShotManifest>();
    if (a.profileId) {
      if (!a.shotIds?.length) throw new Error("Choose the existing shots to format.");
      for (const shotId of a.shotIds) { const shot = project.shots.find(s => s.id === shotId); if (!shot) throw new Error("Unknown shot."); changed.set(shot.id, resolvePresentation(shot, a.profileId, a.overrides)); }
    }
    for (const edit of a.edits ?? []) {
      if (!project.shots.some(s => s.id === edit.id)) throw new Error("Authoring edits must format an existing deliberately authored shot.");
      changed.set(edit.id, edit as ShotManifest);
    }
    const files = [...changed.values()].map(shot => { const file = `.photoshoot/shots/${shot.id}.json`; return { path: file, current: current.get(file) ?? null, proposed: JSON.stringify(shot, null, 2) + "\n" }; });
    if (a.pack) { const file = `.photoshoot/packs/${a.pack.id}.json`; files.push({ path: file, current: current.get(file) ?? null, proposed: JSON.stringify(a.pack, null, 2) + "\n" }); }
    if (!files.length) throw new Error("Choose a shot or pack edit before reviewing.");
    validateRecordingFiles(project, files);
    const revision = fileRevision(current), proposalFingerprint = fingerprint({ projectId: a.projectId, revision, files });
    const preview: RecordingSavePreview = { sequenceRevision: 0, fileRevision: revision, fingerprint: proposalFingerprint, files };
    if (this.reviews.size >= 8) throw new HttpError("Authoring review limit reached.", 429, "REVIEW_LIMIT");
    const reviewId = randomUUID(), expiresAt = Date.now() + 600000;
    this.reviews.set(reviewId, { projectId: a.projectId, root: project.root, expiresAt, preview });
    return { reviewId, projectId: a.projectId, expiresAt: new Date(expiresAt).toISOString(), ...preview };
  }
  async apply(value: unknown) {
    const a = z.object({ reviewId: z.string().uuid(), fingerprint: z.string().length(64), confirmed: z.literal(true) }).strict().parse(value);
    const review = this.reviews.get(a.reviewId);
    if (!review || review.expiresAt <= Date.now() || review.preview.fingerprint !== a.fingerprint) throw new HttpError("Stale authoring review.", 409, "REVIEW_CHANGED");
    this.reviews.delete(a.reviewId);
    const key = "author:" + review.projectId;
    if (this.busy.has(key)) throw new HttpError("Authoring write already in progress.", 409, "AUTHORING_BUSY");
    this.busy.add(key);
    try {
      if ((await this.projects.get(review.projectId)).root !== review.root) throw new Error("Project binding changed.");
      await applyRecordingFiles(review.root, review.preview);
      return { saved: true, projectId: review.projectId, paths: review.preview.files.map(file => file.path) };
    } finally { this.busy.delete(key); }
  }
  private async setPath(setId: string) { return resolveInsideReal(this.runs.paths.runsDirectory, path.join("_capture-sets", `${requireId(setId)}.json`)); }
  private async persist(set: CaptureSet) { await writeJson(await this.setPath(set.id), set); }
  async get(setId: string): Promise<CaptureSet> {
    const set = await readJson<CaptureSet>(await this.setPath(setId));
    if (set.schemaVersion !== 1 || set.id !== setId || !Array.isArray(set.runIds) || set.runIds.length > 80 || new Set(set.runIds).size !== set.runIds.length || !["running", "passed", "changed", "failed"].includes(set.status)) throw new Error("Invalid capture-set record.");
    set.runIds.forEach(requireId); requireId(set.projectId); requireId(set.packId); return set;
  }
  async refresh(projectId: string, packId: string, mode: "refresh" | "verify" = "refresh") {
    requireId(projectId); requireId(packId);
    const key = projectId + ":" + packId;
    if (this.busy.has(key)) throw new HttpError("Pack operation already in progress.", 409, "PACK_BUSY");
    this.busy.add(key); let set: CaptureSet | undefined;
    try {
      const project = await this.projects.get(projectId), pack = project.packs.find(p => p.id === packId);
      if (!pack || !pack.shotIds.length || pack.shotIds.length > 80 || new Set(pack.shotIds).size !== pack.shotIds.length) throw new Error("Choose a bounded nonduplicate pack.");
      const destinations = new Set<string>();
      for (const shotId of pack.shotIds) {
        const shot = project.shots.find(s => s.id === shotId); if (!shot) throw new Error("Pack refers to an unknown shot.");
        const target = await resolveInsideReal(project.root, path.join(shot.output.approvedDirectory, shot.output.filename));
        const outputKey = process.platform === "win32" ? target.toLowerCase() : target;
        if (destinations.has(outputKey)) throw new Error("Pack shots share an approved destination."); destinations.add(outputKey);
      }
      const configuration = configurationFingerprint(project);
      set = { schemaVersion: 1, id: randomUUID(), projectId, packId, mode, startedAt: new Date().toISOString(), configurationFingerprint: configuration, status: "running", runIds: [] };
      await this.persist(set); let changed = false, failed = false;
      for (const shotId of pack.shotIds) {
        if (configurationFingerprint(await this.projects.get(projectId)) !== configuration) throw new Error("Recipe changed during capture set.");
        const report = await this.capture.runShot(projectId, shotId);
        set.runIds.push(report.id); failed ||= report.status === "failed"; changed ||= report.status === "changed" || !report.comparison.baselineExists; await this.persist(set);
      }
      if (configurationFingerprint(await this.projects.get(projectId)) !== configuration) throw new Error("Recipe changed during capture set.");
      set.status = failed ? "failed" : changed ? "changed" : "passed"; set.finishedAt = new Date().toISOString(); await this.persist(set);
      return { ...set, exitCode: failed ? 2 : changed ? 1 : 0 };
    } catch (error) {
      if (set) { set.status = "failed"; set.error = error instanceof Error ? error.message : String(error); set.finishedAt = new Date().toISOString(); await this.persist(set); return { ...set, exitCode: 2 }; }
      throw error;
    } finally { this.busy.delete(key); }
  }
  async review(setId: string) {
    const set = await this.get(setId);
    if (set.status === "running" || set.status === "failed") throw new Error("Only completed nonfailed capture sets can be promoted.");
    if (set.promotion) throw new HttpError("This capture set already has a recorded promotion attempt. Refresh into a new capture set before approving again; never replay a partial write.", 409, "PROMOTION_ALREADY_ATTEMPTED");
    const project = await this.projects.get(set.projectId), pack = project.packs.find(item => item.id === set.packId);
    if (configurationFingerprint(project) !== set.configurationFingerprint || !pack || set.runIds.length !== pack.shotIds.length) throw new Error("Recapture: current recipes or pack membership differ from this capture set.");
    const candidates = [];
    for (const [index, runId] of set.runIds.entries()) {
      const report = await this.runs.get(runId), shot = project.shots.find(s => s.id === report.shotId);
      if (!shot || report.shotId !== pack.shotIds[index] || report.projectId !== project.manifest.id || report.status === "failed" || !report.provenance) throw new Error("Invalid or legacy capture-set run.");
      if (report.provenance.recipeFingerprint !== recipeFingerprint(project, shot)) throw new Error("Recipe changed after capture.");
      const final = await this.runs.artifactPath(runId, "final"); if (!final) throw new Error("Missing final image.");
      const identity = await imageIdentity(final);
      if (identity.finalSha256 !== report.provenance.finalSha256) throw new Error("Run image changed after capture.");
      const destination = await resolveInsideReal(project.root, path.join(shot.output.approvedDirectory, shot.output.filename));
      candidates.push({ runId, shotId: shot.id, destination: path.relative(project.root, destination).split(path.sep).join("/"), baselineSha256: await hashFile(destination), ...identity, provenance: report.provenance });
    }
    return { setId, projectId: set.projectId, fingerprint: fingerprint({ setId, configuration: set.configurationFingerprint, candidates }), candidates };
  }
  async promote(value: unknown) {
    const a = z.object({ setId: id, fingerprint: z.string().length(64), approvalConfirmed: z.literal(true) }).strict().parse(value);
    const lockKey = "promote:" + a.setId;
    if (this.busy.has(lockKey)) throw new Error("Promotion already in progress.");
    this.busy.add(lockKey);
    try {
      const reviewed = await this.review(a.setId);
      if (reviewed.fingerprint !== a.fingerprint) throw new Error("Images, recipes or baselines changed; review again.");
      const set = await this.get(a.setId);
      if (set.promotion) throw new HttpError("Capture set promotion already attempted; refresh and review a new set.", 409, "PROMOTION_ALREADY_ATTEMPTED");
      set.promotion = { status: "partial", runIds: [] }; await this.persist(set);
      try {
        for (const item of reviewed.candidates) {
          const report = await this.runs.get(item.runId), current = await this.projects.get(set.projectId);
          if (configurationFingerprint(current) !== set.configurationFingerprint) throw new Error("Recipe changed during promotion.");
          // Hash checks, byte snapshot, image write and provenance all share RunStore's destination lock.
          await this.runs.approve(current, report, { finalSha256: item.finalSha256, baselineSha256: item.baselineSha256, captureSetId: set.id });
          set.promotion.runIds.push(item.runId); await this.persist(set);
        }
        set.promotion.status = "complete"; await this.persist(set);
      } catch (error) { set.promotion.error = error instanceof Error ? error.message : String(error); await this.persist(set); throw error; }
      return { approved: true, setId: set.id, runIds: set.promotion.runIds };
    } finally { this.busy.delete(lockKey); }
  }
  async freshness(projectId: string, packId: string) {
    const project = await this.projects.get(requireId(projectId)), pack = project.packs.find(p => p.id === requireId(packId)); if (!pack) throw new Error("Unknown pack.");
    return Promise.all(pack.shotIds.map(async shotId => {
      const shot = project.shots.find(s => s.id === shotId); if (!shot) throw new Error("Pack refers to an unknown shot.");
      const filename = await resolveInsideReal(project.root, `.photoshoot/approved/${shotId}.json`);
      let metadata: { provenance?: { recipeFingerprint: string; finalSha256: string } } | undefined;
      try { metadata = await readJson(filename); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      const destination = await resolveInsideReal(project.root, path.join(shot.output.approvedDirectory, shot.output.filename)), image = await hashFile(destination);
      return { shotId, status: image === null ? "missing" : !metadata?.provenance ? "unknown-legacy" : metadata.provenance.recipeFingerprint !== recipeFingerprint(project, shot) ? "stale-recipe" : metadata.provenance.finalSha256 !== image ? "changed-image" : "current" };
    }));
  }
}
