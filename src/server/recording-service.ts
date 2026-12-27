import { randomUUID } from "node:crypto";
import type { Browser, Page, ElementHandle } from "playwright";
import { z } from "zod";
import type { LoadedProject, ShotStep, Viewport } from "../shared/types.js";
import type { InteractionRequest, PackOptions, RecordedStep, RecordingPlan, RecordingSavePreview, RecordingSnapshot, RecordingStart, SequenceEdit } from "../shared/recording.js";
import { stepSchema } from "../shared/schema.js";
import { HttpError } from "./errors.js";
import { fingerprint } from "./fingerprint.js";
import type { ProjectStore } from "./project-store.js";
import { inspectRepository } from "./repository-inspector.js";
import { startTarget, type RunningTarget } from "./target-process.js";
import { createScenePage, launchSceneBrowser, prepareScenePage } from "./scene-runtime.js";
import { executeSceneStep } from "./scene-executor.js";
import { assertPageTargetOrigin } from "./browser-security.js";
import { elementFacts, inspectElement, PREVIEW_MASK, publicRoute, redactDiagnostic, sensitiveText } from "./recorder-selectors.js";
import { applyRecordingFiles, buildRecorderPack, checkpointPrefix, configurationFiles, fileRevision, validateRecordingFiles } from "./recorder-save.js";

const viewportSchema = z.object({ width: z.number().int().min(320).max(1920), height: z.number().int().min(240).max(1200), deviceScaleFactor: z.literal(1).optional() }).strict();
const startSchema = z.object({ projectId: z.string(), sceneId: z.string(), viewport: viewportSchema.optional(), trustConfirmed: z.literal(true), inspectionFingerprint: z.string(), planFingerprint: z.string(), fileRevision: z.string() }).strict();
const idSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const ACTION_TIMEOUT = 8000;
interface Session {
  snapshot: RecordingSnapshot;
  project: LoadedProject;
  plan: RecordingPlan;
  created: number;
  touched: number;
  busy: boolean;
  browser?: Browser;
  target?: RunningTarget;
  page?: Page;
  stamp?: string;
  inspectedElement?: ElementHandle<Element>;
  savePreview?: RecordingSavePreview;
  consoleErrorCount: number;
  verifiedRevision: number | null;
  absoluteTimer?: ReturnType<typeof setTimeout>;
}

function fail(message: string, code = "INVALID_RECORDING", status = 409): never { throw new HttpError(message, status, code); }
function safeStep(value: unknown): ShotStep {
  const parsed = stepSchema.safeParse(value);
  if (!parsed.success) fail("Invalid scene action. Check its fields and limits.", "INVALID_STEP", 400);
  const step = parsed.data as ShotStep;
  if (JSON.stringify(step).length > 4000 || sensitiveText(JSON.stringify(step))) fail("Password, token, and credential actions cannot be recorded. Use a deterministic public fixture.", "SENSITIVE_ACTION", 400);
  return step;
}

export class RecordingService {
  private readonly sessions = new Map<string, Session>();
  private starting = 0;
  private closing = false;
  private readonly timer: ReturnType<typeof setInterval>;
  readonly cleanupErrors: string[] = [];
  hasActiveSessions(): boolean { return this.starting > 0 || this.sessions.size > 0; }
  constructor(private readonly projects: ProjectStore, private readonly limits = { maxSessions: 2, idleMs: 10 * 60_000, absoluteMs: 60 * 60_000 }) {
    this.timer = setInterval(() => { void this.expire().catch(() => undefined); }, 10_000);
    this.timer.unref();
  }

  async plan(projectId: string, sceneId: string, viewportValue?: Viewport): Promise<RecordingPlan> {
    const project = await this.projects.get(projectId);
    if (project.manifest.target.kind !== "web") fail("Native interaction recording is not supported.", "NATIVE_RECORDING_UNSUPPORTED", 400);
    if (!project.scenes.some(item => item.id === sceneId)) fail("Unknown recording scene.", "SCENE_NOT_FOUND", 404);
    const viewport = viewportSchema.parse(viewportValue ?? project.shots.find(shot => shot.sceneId === sceneId)?.viewport ?? { width: 1440, height: 900, deviceScaleFactor: 1 });
    const inspection = await inspectRepository(project.root);
    const target = structuredClone(project.manifest.target);
    if (!target.startCommand || target.reuseExisting) fail("Recording requires an owned launch command with reuseExisting disabled so replay can restart the target.", "OWNED_TARGET_REQUIRED", 400);
    if (sensitiveText(JSON.stringify(target)) || /:\/\/[^/]+@/.test(target.url)) fail("Credential-bearing launch commands or environments are not supported by the recorder.", "SENSITIVE_LAUNCH", 400);
    return { projectId, sceneId, root: project.root, target, viewport, inspectionFingerprint: inspection.fingerprint, planFingerprint: fingerprint({ root: project.root, manifest: project.manifest, sceneId, viewport }), fileRevision: fileRevision(await configurationFiles(project.root)) };
  }

  async start(value: RecordingStart): Promise<RecordingSnapshot> {
    if (value?.trustConfirmed !== true) fail("Explicitly authorize the current launch plan before starting a recording session.", "TRUST_CONFIRMATION_REQUIRED", 403);
    const input = startSchema.parse(value);
    if (this.closing || this.sessions.size + this.starting >= this.limits.maxSessions) fail("Recording session limit reached. Stop an existing session first.", "SESSION_LIMIT");
    this.starting++;
    let session: Session | undefined;
    try {
      const plan = await this.plan(input.projectId, input.sceneId, input.viewport);
      this.matchAuthorization(input, plan);
      const project = await this.projects.get(input.projectId);
      if (fingerprint({ root: project.root, manifest: project.manifest, sceneId: input.sceneId, viewport: plan.viewport }) !== plan.planFingerprint || fileRevision(await configurationFiles(project.root)) !== plan.fileRevision) fail("Configuration changed during launch review.", "LAUNCH_PLAN_CHANGED");
      const scene = structuredClone(project.scenes.find(item => item.id === input.sceneId)!);
      scene.steps.forEach(safeStep);
      const now = Date.now();
      session = { project, plan, created: now, touched: now, busy: true, consoleErrorCount: 0, verifiedRevision: null, snapshot: { id: randomUUID(), projectId: input.projectId, scene, viewport: plan.viewport, sequenceRevision: 0, steps: scene.steps.map(step => ({ id: randomUUID(), step })), checkpoints: [], appliedThrough: null, dirty: false, expiresAt: now + this.limits.idleMs } };
      session.snapshot.steps.forEach((entry, index) => { if (entry.step.action === "clickPoint") entry.pointBinding = this.binding(session!, index); });
      this.sessions.set(session.snapshot.id, session);
      const ownedSession = session;
      session.absoluteTimer = setTimeout(() => {
        void this.dispose(ownedSession).then(() => this.sessions.delete(ownedSession.snapshot.id), () => this.cleanupErrors.push("Absolute-timeout cleanup failed."));
      }, this.limits.absoluteMs);
      session.absoluteTimer.unref();
      await this.resetAndReplay(session, session.snapshot.steps.length);
      return this.snapshot(session);
    } catch (error) {
      if (session) { clearTimeout(session.absoluteTimer); await this.dispose(session); this.sessions.delete(session.snapshot.id); }
      throw error;
    } finally { this.starting--; if (session) session.busy = false; }
  }

  private matchAuthorization(input: Pick<RecordingStart, "inspectionFingerprint" | "planFingerprint" | "fileRevision">, current: RecordingPlan): void {
    if (input.inspectionFingerprint !== current.inspectionFingerprint || input.planFingerprint !== current.planFingerprint || input.fileRevision !== current.fileRevision) fail("The inspected repository, launch plan, or configuration changed. Review and authorize the current launch plan again.", "LAUNCH_PLAN_CHANGED");
  }

  private snapshot(session: Session): RecordingSnapshot {
    session.snapshot.expiresAt = Math.min(session.created + this.limits.absoluteMs, session.touched + this.limits.idleMs);
    session.snapshot.checkpoints = session.snapshot.checkpoints.map(checkpoint => ({ ...checkpoint, valid: checkpoint.through <= session.snapshot.steps.length && checkpoint.prefix === checkpointPrefix(session.snapshot.scene, session.snapshot.steps, checkpoint.through) }));
    return structuredClone(session.snapshot);
  }

  private async use<T>(id: string, action: (session: Session) => Promise<T>): Promise<T> {
    const session = this.sessions.get(id);
    if (!session) fail("Recording session has stopped or expired.", "SESSION_NOT_FOUND", 404);
    if (session.busy) fail("Another recording operation is in progress.", "SESSION_BUSY");
    if (this.expired(session)) { await this.stop(id); fail("Recording session expired.", "SESSION_EXPIRED", 410); }
    session.busy = true;
    session.touched = Date.now();
    try { return await action(session); }
    finally { session.busy = false; }
  }

  get(id: string): Promise<RecordingSnapshot> { return this.use(id, async session => this.snapshot(session)); }
  refresh(id: string): Promise<RecordingSnapshot> { return this.use(id, async session => { await this.preview(session); return this.snapshot(session); }); }
  private sequence(session: Session, revision: number): void {
    if (revision !== session.snapshot.sequenceRevision) fail("Scene sequence changed. Refresh before editing.", "STALE_SEQUENCE");
  }

  private async imageStamp(session: Session): Promise<{ image: Buffer; stamp: string }> {
    const page = session.page!;
    assertPageTargetOrigin(page, session.target!.url, session.project.manifest.target);
    const state = () => page.evaluate(() => {
      const state = (window as typeof window & { __photoshootRevision?: { value: number; document: string } }).__photoshootRevision;
      return { document: state?.document, revision: state?.value, x: scrollX, y: scrollY, width: innerWidth, height: innerHeight };
    });
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await state();
      const image = await page.screenshot({ animations: "disabled", caret: "initial", scale: "css", mask: [page.locator(PREVIEW_MASK)], maskColor: "#64748b", timeout: ACTION_TIMEOUT });
      const after = await state();
      if (fingerprint(before) === fingerprint(after)) return { image, stamp: fingerprint({ state: after, url: page.url(), image: image.toString("base64") }) };
    }
    fail("The target is still changing. Wait for a stable state, then refresh the preview.", "UNSTABLE_PREVIEW");
  }

  private async preview(session: Session): Promise<void> {
    if (!session.page || session.page.isClosed()) fail("The target page is unavailable. Replay from a clean start.", "PAGE_UNAVAILABLE");
    const current = await this.imageStamp(session);
    session.stamp = current.stamp;
    session.snapshot.previewNotice = undefined;
    session.snapshot.frame = { revision: (session.snapshot.frame?.revision ?? 0) + 1, image: "data:image/png;base64," + current.image.toString("base64"), route: publicRoute(session.page.url()), width: session.snapshot.viewport.width, height: session.snapshot.viewport.height };
    session.snapshot.inspection = undefined;
    await session.inspectedElement?.dispose();
    session.inspectedElement = undefined;
  }

  private async previewAfterAction(session: Session): Promise<void> {
    try { await this.preview(session); }
    catch {
      session.stamp = undefined;
      session.snapshot.inspection = undefined;
      session.snapshot.previewNotice = "The action completed, but the preview is still changing or unavailable. Refresh the preview before reviewing another action.";
    }
  }

  private async requireFrame(session: Session, revision: number): Promise<void> {
    if (!session.stamp || revision !== session.snapshot.frame?.revision || (await this.imageStamp(session)).stamp !== session.stamp) {
      session.snapshot.inspection = undefined;
      fail("Preview is stale. Refresh and review the target again.", "STALE_FRAME");
    }
  }

  inspect(id: string, input: { frameRevision: number; x?: number; y?: number; selector?: string }): Promise<RecordingSnapshot> {
    return this.use(id, async session => {
      await this.requireFrame(session, input.frameRevision);
      let element: ElementHandle<Element> | null;
      if (input.selector !== undefined) {
        if (!input.selector || input.selector.length > 500 || sensitiveText(input.selector)) fail("Use a bounded, non-sensitive selector.", "INVALID_SELECTOR", 400);
        const locator = session.page!.locator(input.selector);
        if (await locator.count() !== 1) fail("Inspection selector must match exactly one element.", "SELECTOR_NOT_UNIQUE");
        element = await locator.elementHandle();
      } else {
        const point = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).parse(input);
        const handle = await session.page!.evaluateHandle(({ x, y }) => {
          const hit = document.elementFromPoint(x * innerWidth, y * innerHeight);
          return hit?.closest('button,a,input,textarea,select,[role],[data-testid],label') ?? hit;
        }, point);
        element = handle.asElement() as ElementHandle<Element> | null;
      }
      if (!element) fail("No element at this preview position.", "ELEMENT_NOT_FOUND");
      await session.inspectedElement?.dispose();
      session.inspectedElement = element;
      session.snapshot.inspection = { id: randomUUID(), frameRevision: input.frameRevision, ...await inspectElement(session.page!, element) };
      return this.snapshot(session);
    });
  }

  private async assertPublicTarget(session: Session, step: ShotStep): Promise<void> {
    let element: ElementHandle<Element> | null = null;
    if ("selector" in step && step.selector && ["fill", "press", "select", "click", "hover"].includes(step.action)) {
      const locator = session.page!.locator(step.selector);
      if (await locator.count() !== 1) fail("The selector must still match exactly one element.", "SELECTOR_NOT_UNIQUE");
      element = await locator.elementHandle();
    } else if (step.action === "press") element = (await session.page!.evaluateHandle(() => document.activeElement)).asElement() as ElementHandle<Element>;
    else if (step.action === "clickPoint") element = (await session.page!.evaluateHandle(({ x, y }) => document.elementFromPoint(x * innerWidth, y * innerHeight), step)).asElement() as ElementHandle<Element>;
    try { if (element && (await elementFacts(element)).sensitive) fail("Sensitive fields cannot be recorded or replayed. Use a public fixture.", "SENSITIVE_ACTION", 400); }
    finally { await element?.dispose(); }
  }

  private binding(session: Session, through: number): string { return fingerprint({ prefix: checkpointPrefix(session.snapshot.scene, session.snapshot.steps, through), viewport: session.snapshot.viewport }); }

  interact(id: string, input: InteractionRequest): Promise<RecordingSnapshot> {
    return this.use(id, async session => {
      this.sequence(session, input.sequenceRevision);
      if (input.reviewed !== true) fail("Review this interaction before execution.", "INTERACTION_REVIEW_REQUIRED", 403);
      if (session.snapshot.appliedThrough !== session.snapshot.steps.length) fail("Replay the entire edited sequence before appending an interaction.", "REPLAY_REQUIRED");
      if (session.snapshot.steps.length >= 200) fail("A recording supports at most 200 steps.", "RECORDING_LIMIT");
      const step = safeStep(input.step);
      if (step.action === "hover" && input.enableHover !== true) fail("Enable deliberate hover recording first.", "HOVER_DISABLED", 400);
      await this.requireFrame(session, input.frameRevision);
      let choice;
      if ("selector" in step && step.selector && !["waitFor", "scroll"].includes(step.action)) {
        const inspection = session.snapshot.inspection;
        choice = inspection?.candidates.find(candidate => candidate.id === input.candidateId);
        if (!inspection || inspection.id !== input.inspectionId || inspection.frameRevision !== input.frameRevision || !choice?.actionable || choice.selector !== step.selector) fail("Inspect and choose a unique actionable selector on the current preview.", "SELECTOR_REVIEW_REQUIRED");
        const same = await session.page!.locator(choice.selector).evaluate((node, selected) => node === selected, session.inspectedElement!).catch(() => false);
        if (!same) fail("The inspected element changed. Inspect it again.", "STALE_SELECTOR");
      }
      await this.assertPublicTarget(session, step);
      const entry: RecordedStep = { id: randomUUID(), step, selectorChoice: choice, pointBinding: step.action === "clickPoint" ? this.binding(session, session.snapshot.steps.length) : undefined };
      try { await executeSceneStep(session.page!, step, session.target!.url, session.snapshot.viewport, session.project.manifest.target); }
      catch (error) { await this.recordFailure(session, session.snapshot.steps.length, step, error); return this.snapshot(session); }
      session.snapshot.steps.push(entry);
      session.snapshot.appliedThrough = session.snapshot.steps.length;
      this.changed(session);
      session.verifiedRevision = session.snapshot.sequenceRevision;
      session.snapshot.failure = undefined;
      await this.previewAfterAction(session);
      return this.snapshot(session);
    });
  }

  private changed(session: Session): void {
    session.snapshot.sequenceRevision++;
    session.snapshot.dirty = true;
    session.savePreview = undefined;
  }

  edit(id: string, revision: number, edit: SequenceEdit): Promise<RecordingSnapshot> {
    return this.use(id, async session => {
      this.sequence(session, revision);
      const steps = session.snapshot.steps;
      if (!Number.isInteger(edit.index) || edit.index < 0 || edit.index >= steps.length + (edit.kind === "insert" ? 1 : 0)) fail("Invalid step position.", "INVALID_STEP_INDEX", 400);
      if (edit.kind === "insert" || edit.kind === "replace") {
        const step = safeStep(edit.step);
        if (["fill", "select", "press"].includes(step.action)) await this.assertPublicTarget(session, step);
        let pointBinding: string | undefined;
        if (step.action === "clickPoint") {
          if (edit.kind !== "replace" || session.snapshot.appliedThrough !== edit.index) fail("Replay through the preceding step, then use Point Studio to repair this point.", "POINT_PREVIEW_REQUIRED");
          await this.requireFrame(session, edit.frameRevision!);
          pointBinding = this.binding(session, edit.index);
        }
        if (edit.kind === "insert") { if (steps.length >= 200) fail("Step limit reached.", "RECORDING_LIMIT"); steps.splice(edit.index, 0, { id: randomUUID(), step }); }
        else steps[edit.index] = { id: steps[edit.index].id, step, pointBinding };
      } else if (edit.kind === "remove") steps.splice(edit.index, 1);
      else if (edit.kind === "move") {
        if (!Number.isInteger(edit.to) || edit.to < 0 || edit.to >= steps.length) fail("Invalid destination step.", "INVALID_STEP_INDEX", 400);
        steps.splice(edit.to, 0, steps.splice(edit.index, 1)[0]);
      } else fail("Unknown sequence edit.", "INVALID_EDIT", 400);
      this.changed(session);
      session.snapshot.appliedThrough = null;
      session.verifiedRevision = null;
      session.snapshot.inspection = undefined;
      return this.snapshot(session);
    });
  }

  replay(id: string, revision: number, through: number): Promise<RecordingSnapshot> {
    return this.use(id, async session => {
      this.sequence(session, revision);
      if (!Number.isInteger(through) || through < 0 || through > session.snapshot.steps.length) fail("Invalid replay prefix.", "INVALID_STEP_INDEX", 400);
      this.matchAuthorization(session.plan, await this.plan(session.snapshot.projectId, session.snapshot.scene.id, session.snapshot.viewport));
      await this.resetAndReplay(session, through);
      return this.snapshot(session);
    });
  }

  private async resetAndReplay(session: Session, through: number): Promise<void> {
    await this.dispose(session);
    session.snapshot.appliedThrough = null;
    session.snapshot.failure = undefined;
    session.verifiedRevision = null;
    session.consoleErrorCount = 0;
    try {
      session.target = await startTarget(session.project);
      if (!this.sessions.has(session.snapshot.id) || Date.now() - session.created >= this.limits.absoluteMs) fail("Recording session expired.", "SESSION_EXPIRED", 410);
      if (!session.target.owned) fail("Recorder target must be owned.", "OWNED_TARGET_REQUIRED");
      session.browser = await launchSceneBrowser();
      if (!this.sessions.has(session.snapshot.id) || Date.now() - session.created >= this.limits.absoluteMs) fail("Recording session expired.", "SESSION_EXPIRED", 410);
      session.page = await createScenePage(session.browser, session.project, session.snapshot.scene, session.snapshot.viewport, session.target.url);
      session.page.setDefaultTimeout(ACTION_TIMEOUT);
      session.page.on("console", message => { if (message.type() === "error") session.consoleErrorCount++; });
      session.page.on("pageerror", () => session.consoleErrorCount++);
      await session.page.context().addInitScript(() => {
        const state = { value: 0, document: crypto.randomUUID() };
        Object.defineProperty(window, "__photoshootRevision", { value: state });
        new MutationObserver(records => {
          const overlay = { matches(node: Node) { return node instanceof Element && node.matches("x-pw-glass"); } };
          if (records.some(record => !overlay.matches(record.target) && !(record.type === "childList" && [...record.addedNodes, ...record.removedNodes].every(node => overlay.matches(node))))) state.value++;
        }).observe(document, { subtree: true, attributes: true, characterData: true, childList: true });
        for (const event of ["input", "change", "scroll"]) addEventListener(event, () => state.value++, true);
      });
      await prepareScenePage(session.page, session.project, session.snapshot.scene, session.target.url);
      for (let index = 0; index < through; index++) {
        const entry = session.snapshot.steps[index];
        try {
          if (entry.pointBinding && entry.pointBinding !== this.binding(session, index)) fail("Point prefix changed. Replay to immediately before this action and repair it in Point Studio.", "POINT_PREVIEW_REQUIRED");
          await this.assertPublicTarget(session, entry.step);
          await executeSceneStep(session.page, entry.step, session.target.url, session.snapshot.viewport, session.project.manifest.target);
        } catch (error) { await this.recordFailure(session, index, entry.step, error); return; }
      }
      session.snapshot.appliedThrough = through;
      if (through === session.snapshot.steps.length) session.verifiedRevision = session.snapshot.sequenceRevision;
      await this.previewAfterAction(session);
    } catch (error) {
      await this.dispose(session);
      fail("Recording target failed to start: " + redactDiagnostic(error instanceof Error ? error.message : String(error)), "RECORDING_START_FAILED", 400);
    }
  }

  private async recordFailure(session: Session, index: number, step: ShotStep, error: unknown): Promise<void> {
    if (Date.now() - session.created >= this.limits.absoluteMs) fail("Recording session expired.", "SESSION_EXPIRED", 410);
    session.snapshot.appliedThrough = null;
    session.verifiedRevision = null;
    session.snapshot.failure = { stepIndex: index, action: step.action, selector: "selector" in step ? step.selector : undefined, route: publicRoute(session.page!.url()), timeoutMs: step.action === "waitFor" ? step.timeoutMs ?? 30000 : ACTION_TIMEOUT, message: error instanceof HttpError ? redactDiagnostic(error.message) : "The " + step.action + " action failed. Check its selector, readiness, and target state.", targetLogTail: session.target!.logs.slice(-10).map(redactDiagnostic), consoleErrorCount: session.consoleErrorCount };
    await this.preview(session).catch(() => { session.stamp = undefined; });
  }

  checkpoint(id: string, revision: number, input: { id: string; name: string }): Promise<RecordingSnapshot> {
    return this.use(id, async session => {
      this.sequence(session, revision);
      const checkpoint = z.object({ id: idSchema, name: z.string().trim().min(1).max(100) }).parse(input);
      if (sensitiveText(checkpoint.name)) fail("Use a public checkpoint label.", "SENSITIVE_ACTION", 400);
      if (!session.stamp) fail("Refresh the preview before marking a shot checkpoint.", "STALE_FRAME");
      const through = session.snapshot.appliedThrough;
      if (through === null || session.snapshot.failure) fail("Replay successfully to the desired state before marking a checkpoint.", "REPLAY_REQUIRED");
      const item = { ...checkpoint, through, prefix: checkpointPrefix(session.snapshot.scene, session.snapshot.steps, through), valid: true };
      const existing = session.snapshot.checkpoints.findIndex(candidate => candidate.id === item.id);
      if (existing >= 0) session.snapshot.checkpoints[existing] = item;
      else { if (session.snapshot.checkpoints.length >= 12) fail("Checkpoint limit reached.", "RECORDING_LIMIT"); session.snapshot.checkpoints.push(item); }
      const verified = session.verifiedRevision === session.snapshot.sequenceRevision;
      this.changed(session);
      if (verified) session.verifiedRevision = session.snapshot.sequenceRevision;
      return this.snapshot(session);
    });
  }

  previewSave(id: string, revision: number, options?: PackOptions): Promise<RecordingSavePreview> {
    return this.use(id, async session => {
      this.sequence(session, revision);
      if (session.verifiedRevision !== revision) fail("Replay the complete sequence successfully before saving.", "REPLAY_REQUIRED");
      const current = await configurationFiles(session.project.root);
      if (fileRevision(current) !== session.plan.fileRevision) fail("Project configuration changed outside this session. Stop and review it again before saving.", "CONFIGURATION_CHANGED");
      const snapshot = this.snapshot(session);
      const files = buildRecorderPack(session.project, snapshot.scene, snapshot.steps, snapshot.checkpoints, options, snapshot.viewport).map(file => ({ path: file.path, current: current.get(file.path) ?? null, proposed: JSON.stringify(file.value, null, 2) + "\n" }));
      validateRecordingFiles(session.project, files);
      const core = { sequenceRevision: revision, fileRevision: session.plan.fileRevision, files };
      session.savePreview = { ...core, fingerprint: fingerprint(core) };
      return structuredClone(session.savePreview);
    });
  }

  save(id: string, input: { fingerprint: string; sequenceRevision: number; fileRevision: string; confirmed: boolean; allowOverwrite: boolean }): Promise<RecordingSnapshot> {
    return this.use(id, async session => {
      this.sequence(session, input.sequenceRevision);
      const preview = session.savePreview;
      if (input.confirmed !== true || !preview || input.fingerprint !== preview.fingerprint || input.fileRevision !== preview.fileRevision) fail("Review and explicitly confirm the exact current and proposed files before saving.", "SAVE_REVIEW_REQUIRED", 403);
      if (preview.files.some(file => file.current !== null && file.current !== file.proposed) && input.allowOverwrite !== true) fail("Explicit overwrite authorization is required for the displayed existing files.", "OVERWRITE_CONFIRMATION_REQUIRED", 403);
      await applyRecordingFiles(session.project.root, preview);
      session.project = await this.projects.get(session.snapshot.projectId);
      const currentPlan = await this.plan(session.snapshot.projectId, session.snapshot.scene.id, session.snapshot.viewport);
      if (currentPlan.planFingerprint !== session.plan.planFingerprint || currentPlan.inspectionFingerprint !== session.plan.inspectionFingerprint) fail("Files were saved, but the launch evidence changed. Stop and authorize a new session.", "LAUNCH_PLAN_CHANGED");
      session.plan = currentPlan;
      session.snapshot.dirty = false;
      session.savePreview = undefined;
      return this.snapshot(session);
    });
  }

  private expired(session: Session): boolean { return Date.now() - session.touched >= this.limits.idleMs || Date.now() - session.created >= this.limits.absoluteMs; }
  async expire(): Promise<void> {
    for (const [id, session] of this.sessions) if (!session.busy && this.expired(session)) {
      try { await this.stop(id); } catch (error) { this.cleanupErrors.push(redactDiagnostic(String(error))); }
    }
  }
  private async dispose(session: Session): Promise<void> {
    const errors: string[] = [];
    try { await session.browser?.close(); session.browser = undefined; session.page = undefined; }
    catch { errors.push("Browser cleanup failed."); }
    try { await session.target?.stop(); session.target = undefined; }
    catch { errors.push("Owned target cleanup failed."); }
    session.inspectedElement = undefined;
    session.snapshot.inspection = undefined;
    session.stamp = undefined;
    if (errors.length) fail(errors.join(" "), "SESSION_CLEANUP_FAILED", 500);
  }
  async stop(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return;
    if (session.busy) fail("Wait for the active operation before stopping this session.", "SESSION_BUSY");
    session.busy = true;
    try { await this.dispose(session); clearTimeout(session.absoluteTimer); this.sessions.delete(id); }
    finally { session.busy = false; }
  }
  async close(): Promise<void> {
    this.closing = true;
    clearInterval(this.timer);
    while (this.starting) await new Promise(resolve => setTimeout(resolve, 50));
    for (const [id, session] of this.sessions) {
      while (session.busy) await new Promise(resolve => setTimeout(resolve, 50));
      await this.stop(id);
    }
  }
}
