import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import type { ProjectStore } from "./project-store.js";
import type { CaptureEngine } from "./capture-engine.js";
import type { CaptureRunner, RunnerCaptureResult } from "./capture-runner.js";
import type { LoadedProject, ShotManifest } from "../shared/types.js";
import { assertSafeTargetUrl } from "../shared/security.js";
import { clampPixelRect, fallbackFrame, fitAspectRatio } from "../shared/frame.js";
import { webCheckpointSchemas, MAX_CHECKPOINT_BYTES, MAX_CHECKPOINT_PIXELS, type PageCheck, type PageCheckpointPlan, type WebCheckpointFrame } from "../shared/web-checkpoints.js";
import { configurationFingerprint, recipeFingerprint } from "./asset-provenance.js";
import { fingerprint } from "./fingerprint.js";
import { HttpError } from "./errors.js";

const TTL = 15 * 60 * 1000;
interface Session {
  id: string; projectId: string; binding: string; configuration: string;
  expiresAt: number; sequence: number; busy: boolean; timer: NodeJS.Timeout;
  prepared?: PageCheckpointPlan;
}
function reject(message: string, code: string, status = 409): never { throw new HttpError(message, status, code); }
function projectBinding(project: LoadedProject): string { return fingerprint({ root: project.root, target: project.manifest.target }); }
function expectedChecks(shot: ShotManifest): PageCheck[] {
  const checks: PageCheck[] = [];
  for (const [kind, values] of [
    ["requiredText", shot.validation.requiredText], ["forbiddenText", shot.validation.forbiddenText],
    ["requiredSelector", shot.validation.requiredSelectors], ["forbiddenSelector", shot.validation.forbiddenSelectors]
  ] as const) {
    for (const [index, value] of (values ?? []).entries()) {
      if (value.length > 4096) reject("Checkpoint validation rule is too long.", "CHECKPOINT_RULE_LIMIT", 400);
      checks.push({ id: kind + ":" + index, kind, value });
    }
  }
  if (shot.validation.noHorizontalOverflow) checks.push({ id: "horizontalOverflow", kind: "horizontalOverflow" });
  if (shot.validation.failOnConsoleError) checks.push({ id: "console", kind: "console" });
  if (checks.length > 256) reject("Too many checkpoint validation rules.", "CHECKPOINT_RULE_LIMIT", 400);
  return checks;
}
/** Decode/re-encode only bounded PNG pixels. No filename, URL fetch, browser or evaluator is accepted. */
export async function externalPageRunner(plan: PageCheckpointPlan, input: WebCheckpointFrame): Promise<CaptureRunner> {
  if (input.sourceOrigin !== plan.sourceOrigin || input.viewport.width !== plan.viewport.width || input.viewport.height !== plan.viewport.height) reject("Page origin or viewport differs from the prepared recipe.", "CHECKPOINT_FRAME_MISMATCH");
  const bytes = Buffer.from(input.pngBase64, "base64");
  if (bytes.length > MAX_CHECKPOINT_BYTES || bytes.toString("base64") !== input.pngBase64 || bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") reject("Expected canonical bounded PNG bytes.", "INVALID_CHECKPOINT_PNG", 400);
  const image = sharp(bytes, { limitInputPixels: MAX_CHECKPOINT_PIXELS, failOn: "error" });
  const info = await image.metadata();
  if (info.format !== "png" || (info.pages ?? 1) !== 1 || info.width !== plan.viewport.width || info.height !== plan.viewport.height) reject("PNG format/dimensions do not match the prepared viewport.", "CHECKPOINT_FRAME_MISMATCH");
  const canonical = await image.png({ compressionLevel: 9 }).toBuffer();
  const byId = new Map(input.checks.map(item => [item.id, item.passed]));
  if (byId.size !== input.checks.length || byId.size !== plan.checks.length || plan.checks.some(item => !byId.has(item.id))) reject("Client validation facts do not match the prepared rules.", "CHECKPOINT_FACTS_MISMATCH");
  for (const [key, expected] of Object.entries(plan.expectedContext)) {
    if (expected !== undefined && input.context[key as keyof WebCheckpointFrame["context"]] !== expected) reject("Page context does not match recipe: " + key, "CHECKPOINT_CONTEXT_MISMATCH");
  }
  let framePixels = fallbackFrame(plan.frame, plan.viewport);
  if (plan.frame.kind === "anchor" && input.anchor) {
    const { x, y, width, height } = input.anchor, padding = plan.frame.padding;
    framePixels = fitAspectRatio(clampPixelRect({ x: x - padding.left, y: y - padding.top, width: width + padding.left + padding.right, height: height + padding.top + padding.bottom }, plan.viewport), plan.frame.aspectRatio, plan.viewport);
  } else if (plan.frame.kind !== "anchor" && input.anchor) reject("Unexpected anchor facts for this shot.", "CHECKPOINT_FACTS_MISMATCH");
  const validation = { passed: plan.checks.every(item => byId.get(item.id) === true), checks: plan.checks.map(item => ({ kind: item.kind, label: item.kind + (item.value ? ": " + item.value : ""), passed: byId.get(item.id) === true, detail: "Reported by the authorized test-owned page adapter; not independent service DOM verification." })) };
  const result: RunnerCaptureResult = { source: plan.sourceOrigin, framePixels, validation };
  return { kind: "web", currentCapture: () => result, capture: async ({ rawPath }) => { await fs.writeFile(rawPath, canonical, { flag: "wx" }); return result; }, stop: async () => undefined };
}

/** Transient test-page coordinator; capture/composition/comparison/storage/approval stay in CaptureEngine. */
export class WebCheckpointService {
  private readonly sessions = new Map<string, Session>();
  private readonly starting = new Set<string>();
  private closed = false;
  constructor(private readonly projects: ProjectStore, private readonly capture: CaptureEngine, private readonly now = () => Date.now()) {}
  isBusy() { return this.starting.size > 0 || [...this.sessions.values()].some(session => session.busy); }
  hasActiveSessions(): boolean { return this.starting.size > 0 || this.sessions.size > 0; }
  private session(id: string): Session {
    const session = this.sessions.get(id);
    if (this.closed || !session || session.expiresAt <= this.now()) reject("Checkpoint session expired or authority stopped.", "CHECKPOINT_SESSION_EXPIRED", 410);
    return session;
  }
  private async project(session: Session) {
    const project = await this.projects.get(session.projectId);
    if (project.manifest.target.kind !== "web" || projectBinding(project) !== session.binding || configurationFingerprint(project) !== session.configuration) reject("Project or recipes changed; start a new reviewed checkpoint session.", "CHECKPOINT_PROJECT_CHANGED");
    return project;
  }
  async start(value: unknown) {
    const a = webCheckpointSchemas["checkpoints.web.start"].parse(value);
    if (this.closed) reject("Authority is stopping.", "AUTHORITY_STOPPING", 503);
    if (this.sessions.has(a.sessionId) || this.starting.has(a.sessionId)) reject("Session ID is already in use.", "CHECKPOINT_SESSION_EXISTS");
    if (this.sessions.size + this.starting.size >= 8) reject("Checkpoint session limit reached.", "CHECKPOINT_SESSION_LIMIT", 429);
    this.starting.add(a.sessionId);
    try {
      const project = await this.projects.get(a.projectId);
      if (project.manifest.target.kind !== "web") reject("Test-owned page checkpoints require a web project.", "WEB_TARGET_REQUIRED", 400);
      if (project.manifest.target.url.includes("${")) reject("Set a concrete test-owned origin in the reviewed web recipe; this adapter never starts a target or substitutes ports.", "CHECKPOINT_CONCRETE_URL_REQUIRED", 400);
      const sourceOrigin = assertSafeTargetUrl(project.manifest.target.url, project.manifest.target).origin;
      if (this.closed) reject("Authority is stopping.", "AUTHORITY_STOPPING", 503);
      const expiresAt = this.now() + TTL;
      const timer = setTimeout(() => { const session = this.sessions.get(a.sessionId); if (session && !session.busy) this.sessions.delete(a.sessionId); }, TTL); timer.unref();
      this.sessions.set(a.sessionId, { id: a.sessionId, projectId: a.projectId, binding: projectBinding(project), configuration: configurationFingerprint(project), expiresAt, sequence: 0, busy: false, timer });
      return { schemaVersion: 1 as const, sessionId: a.sessionId, projectId: a.projectId, targetMode: "test-owned-page" as const, sourceOrigin, expiresAt: new Date(expiresAt).toISOString(), approval: "separate-explicit-operation" };
    } finally { this.starting.delete(a.sessionId); }
  }
  async prepare(value: unknown): Promise<PageCheckpointPlan> {
    const a = webCheckpointSchemas["checkpoints.web.prepare"].parse(value), session = this.session(a.sessionId);
    if (session.busy) reject("Checkpoint request already in progress.", "CHECKPOINT_BUSY");
    session.busy = true;
    try {
      const project = await this.project(session), shot = project.shots.find(item => item.id === a.shotId);
      if (!shot) reject("Unknown checkpoint shot.", "SHOT_NOT_FOUND", 404);
      const scene = project.scenes.find(item => item.id === shot.sceneId);
      if (!scene || project.manifest.target.kind !== "web") reject("Unknown checkpoint scene.", "SCENE_NOT_FOUND", 404);
      if (shot.viewport.width * shot.viewport.height > MAX_CHECKPOINT_PIXELS) reject("Checkpoint viewport exceeds pixel budget.", "CHECKPOINT_FRAME_LIMIT", 400);
      const stableForMs = shot.validation.stableForMs ?? 500;
      if (stableForMs > 10000) reject("Checkpoint stability window exceeds its preparation deadline.", "CHECKPOINT_FRAME_LIMIT", 400);
      const maskSelectors = [...new Set(['input[type="password"]', ...(scene.hideSelectors ?? [])])];
      if (maskSelectors.length > 256 || maskSelectors.some(selector => selector.length > 4096)) reject("Checkpoint mask selector budget exceeded.", "CHECKPOINT_MASK_LIMIT", 400);
      if (shot.frame.kind === "anchor" && shot.frame.selector.length > 4096) reject("Checkpoint anchor selector budget exceeded.", "CHECKPOINT_MASK_LIMIT", 400);
      const plan: PageCheckpointPlan = { schemaVersion: 1, evidenceSource: "authorized-test-owned-page", sessionId: session.id, projectId: session.projectId, checkpoint: a.checkpoint, shotId: a.shotId,
        preparationId: randomUUID(), expiresAt: new Date(Math.min(session.expiresAt, this.now() + 60000)).toISOString(), recipeFingerprint: recipeFingerprint(project, shot),
        sourceOrigin: assertSafeTargetUrl(project.manifest.target.url, project.manifest.target).origin, viewport: shot.viewport, frame: shot.frame, stableForMs,
        maskSelectors, checks: expectedChecks(shot),
        expectedContext: { locale: scene.locale ?? project.manifest.defaults?.locale, timezoneId: scene.timezoneId ?? project.manifest.defaults?.timezoneId, colorScheme: scene.colorScheme ?? project.manifest.defaults?.colorScheme, reducedMotion: scene.reducedMotion, deviceScaleFactor: shot.viewport.deviceScaleFactor } };
      this.session(session.id); session.prepared = structuredClone(plan); return plan;
    } finally { session.busy = false; }
  }
  async captureFrame(value: unknown) {
    const a = webCheckpointSchemas["checkpoints.web.capture"].parse(value), session = this.session(a.sessionId);
    if (session.busy) reject("Checkpoint request already in progress.", "CHECKPOINT_BUSY");
    const plan = session.prepared;
    if (!plan || plan.preparationId !== a.preparationId || plan.recipeFingerprint !== a.recipeFingerprint || Date.parse(plan.expiresAt) <= this.now()) reject("Preparation expired or was consumed; prepare a new checkpoint.", "CHECKPOINT_PREPARATION_EXPIRED");
    // Consume before any await. Failed/uncertain captures are never automatically replayed.
    session.prepared = undefined; session.busy = true;
    try {
      await this.project(session);
      const runner = await externalPageRunner(plan, a);
      this.session(session.id);
      const sequence = ++session.sequence;
      const report = await this.capture.runExternalFrame(session.projectId, plan.shotId, runner, plan.recipeFingerprint);
      return { schemaVersion: 1, sessionId: session.id, projectId: session.projectId, checkpoint: plan.checkpoint, sequence, targetMode: "test-owned-page", evidenceSource: plan.evidenceSource,
        outcome: report.status === "failed" ? "failed" : !report.comparison.baselineExists ? "unbaselined" : report.status === "changed" ? "changed" : "same", report };
    } finally {
      session.busy = false;
      if (session.expiresAt <= this.now()) { clearTimeout(session.timer); this.sessions.delete(session.id); }
    }
  }
  stop(value: unknown) {
    const a = webCheckpointSchemas["checkpoints.web.stop"].parse(value), session = this.sessions.get(a.sessionId);
    if (!session) return { stopped: false, sessionId: a.sessionId };
    if (session.busy) reject("Wait for the current checkpoint before stopping.", "CHECKPOINT_BUSY");
    clearTimeout(session.timer); this.sessions.delete(session.id);
    return { stopped: true, sessionId: session.id, checkpointsCaptured: session.sequence };
  }
  close() { this.closed = true; for (const session of this.sessions.values()) clearTimeout(session.timer); this.sessions.clear(); }
}
