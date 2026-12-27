import { randomUUID } from "node:crypto";
import type { LoadedProject, WindowsTargetManifest } from "../shared/types.js";
import { fingerprint } from "./fingerprint.js";
import type { ProjectStore } from "./project-store.js";
import { decodeNativeFrame, discoverySchema, nativeError, uiaActionResultSchema, uiaActionTargetSchema, uiaInspectionSchema, WindowsHelper, type NativeActionKind, type UiaActionTarget, type UiaInspection, type WindowEvidence } from "./windows-helper.js";

interface Selection {
  helper: WindowsHelper;
  fingerprint: string;
  discoveryId: string;
  expiresAt: number;
  windows: Array<WindowEvidence & { candidate: number }>;
  reviewed?: WindowEvidence & { candidate: number };
  inspection?: { id: string; result: UiaInspection };
  actionReview?: { id: string; inspectionId: string; action: NativeActionKind; target: UiaActionTarget; expiresAt: number };
  timer: NodeJS.Timeout;
  busy: boolean;
}
const projectIdentity = (project: LoadedProject) => fingerprint({ root: project.root, target: project.manifest.target });
const NATIVE_INVOKE_TRANSPORT = "win32-button-command" as const;

/** Ephemeral reviews only. Nothing in this registry is persisted to the run store. */
export class WindowsTargets {
  private selections = new Map<string, Selection>();
  private discovering = new Set<string>();
  private closing = false;
  private cleanupFailed = false;
  private probing = 0;
  constructor(private readonly projects: ProjectStore, private readonly start = () => WindowsHelper.start()) {}
  hasActiveReviews(): boolean {
    return this.selections.size > 0 || this.discovering.size > 0 || this.probing > 0 || this.cleanupFailed;
  }

  async support() {
    if (this.closing || this.cleanupFailed) throw nativeError("SESSION_CLOSED");
    if (this.selections.size + this.discovering.size + this.probing >= 4) throw nativeError("SESSION_LIMIT");
    this.probing++;
    let helper: WindowsHelper | undefined;
    try { helper = await this.start(); return await helper.support(); }
    finally { try { if (helper) await helper.close(); } finally { this.probing--; } }
  }

  async discover(projectId: string) {
    if (this.closing || this.cleanupFailed) throw nativeError("SESSION_CLOSED");
    if (this.discovering.has(projectId) || this.selections.get(projectId)?.busy) throw nativeError("CAPTURE_BUSY");
    if (this.selections.size + this.discovering.size + this.probing >= 4 && !this.selections.has(projectId)) throw nativeError("SESSION_LIMIT");
    this.discovering.add(projectId);
    let helper: WindowsHelper | undefined;
    try {
      const project = await this.projects.get(projectId);
      if (project.manifest.target.kind !== "windows") throw nativeError("WINDOWS_TARGET_REQUIRED");
      await this.release(projectId);
      helper = await this.start();
      const { response } = await helper.request("discover", project.manifest.target.selector as unknown as Record<string, unknown>);
      const { windows } = discoverySchema.parse(response);
      if (this.closing) throw nativeError("SESSION_CLOSED");
      const discoveryId = randomUUID(); const expiresAt = Date.now() + 110000;
      const timer = setTimeout(() => { void this.release(projectId).catch(() => { this.cleanupFailed = true; }); }, 110000);
      timer.unref();
      this.selections.set(projectId, { helper, windows, discoveryId, expiresAt, timer, fingerprint: projectIdentity(project), busy: false });
      return { discoveryId, expiresAt, resolution: windows.length === 1 ? "unique" : windows.length ? "ambiguous" : "missing", windows };
    } catch (error) { if (helper) await helper.close(); throw error; }
    finally { this.discovering.delete(projectId); }
  }

  async review(projectId: string, value: unknown) {
    const input = value as { discoveryId?: unknown; hwnd?: unknown; reviewConfirmed?: unknown } | undefined;
    if (input?.reviewConfirmed !== true || typeof input.discoveryId !== "string" || typeof input.hwnd !== "string") throw nativeError("REVIEW_REQUIRED");
    const selection = this.selections.get(projectId);
    const project = await this.projects.get(projectId);
    if (!selection || selection.discoveryId !== input.discoveryId || selection.expiresAt <= Date.now() || selection.fingerprint !== projectIdentity(project)) throw nativeError("REVIEW_EXPIRED");
    if (selection.busy) throw nativeError("CAPTURE_BUSY");
    const window = selection.windows.find(item => item.hwnd === input.hwnd);
    if (!window) throw nativeError("IDENTITY_MISMATCH");
    if (window.refusal !== "OK") throw nativeError(window.refusal);
    selection.reviewed = window;
    selection.inspection = undefined;
    selection.actionReview = undefined;
    return { reviewed: true, expiresAt: selection.expiresAt };
  }

  async inspect(projectId: string): Promise<UiaInspection & { inspectionId: string }> {
    const selection = this.selections.get(projectId);
    if (!selection?.reviewed) throw nativeError("REVIEW_REQUIRED");
    const project = await this.projects.get(projectId);
    if (project.manifest.target.kind !== "windows") throw nativeError("WINDOWS_TARGET_REQUIRED");
    if (selection.expiresAt <= Date.now() || selection.fingerprint !== projectIdentity(project)) throw nativeError("REVIEW_EXPIRED");
    if (selection.busy) throw nativeError("CAPTURE_BUSY");
    selection.inspection = undefined;
    selection.actionReview = undefined;
    selection.busy = true;
    try {
      const { candidate, hwnd } = selection.reviewed;
      const { response } = await selection.helper.request("inspect", { candidate, hwnd });
      const result = uiaInspectionSchema.parse(response);
      const inspectionId = randomUUID();
      selection.inspection = { id: inspectionId, result };
      return { ...result, inspectionId };
    } finally {
      selection.busy = false;
    }
  }

  async previewAction(projectId: string, value: unknown) {
    const input = value as { inspectionId?: unknown; nodeId?: unknown; action?: unknown } | undefined;
    if (typeof input?.inspectionId !== "string" || typeof input.nodeId !== "string" || input.action !== "invoke") throw nativeError("BAD_REQUEST");
    const selection = this.selections.get(projectId);
    if (!selection?.reviewed) throw nativeError("REVIEW_REQUIRED");
    const project = await this.projects.get(projectId);
    if (project.manifest.target.kind !== "windows") throw nativeError("WINDOWS_TARGET_REQUIRED");
    if (selection.expiresAt <= Date.now() || selection.fingerprint !== projectIdentity(project)) throw nativeError("REVIEW_EXPIRED");
    if (selection.busy) throw nativeError("CAPTURE_BUSY");
    if (!selection.inspection || selection.inspection.id !== input.inspectionId) throw nativeError("UIA_INSPECTION_STALE");
    selection.actionReview = undefined;
    const node = selection.inspection.result.nodes.find(candidate => candidate.id === input.nodeId);
    if (!node) throw nativeError("UIA_TARGET_CHANGED");
    if (node.depth === 0 || !node.automationId) throw nativeError("UIA_TARGET_UNSTABLE");
    if (node.password) throw nativeError("SENSITIVE_CONTROL");
    if (!node.enabled || node.offscreen) throw nativeError("UIA_TARGET_UNAVAILABLE");
    if (!node.patterns.invoke ||
        node.controlType !== 50000 ||
        node.controlTypeName !== "button" ||
        node.className !== "Button" ||
        node.frameworkId !== "Win32") throw nativeError("ACTION_UNSUPPORTED");
    const target = uiaActionTargetSchema.parse({
      automationId: node.automationId,
      controlType: node.controlType,
      controlTypeName: node.controlTypeName,
      name: node.name,
      className: node.className,
      frameworkId: node.frameworkId,
      bounds: node.bounds
    });
    const actionReviewId = randomUUID();
    const expiresAt = Math.min(selection.expiresAt, Date.now() + 30000);
    selection.actionReview = { id: actionReviewId, inspectionId: input.inspectionId, action: "invoke", target, expiresAt };
    return { actionReviewId, expiresAt, action: "invoke" as const, transport: NATIVE_INVOKE_TRANSPORT, target };
  }

  async executeAction(projectId: string, value: unknown) {
    const input = value as { actionReviewId?: unknown; reviewConfirmed?: unknown } | undefined;
    if (typeof input?.actionReviewId !== "string" || input.reviewConfirmed !== true) throw nativeError("REVIEW_REQUIRED");
    const selection = this.selections.get(projectId);
    if (!selection?.reviewed) throw nativeError("REVIEW_REQUIRED");
    const project = await this.projects.get(projectId);
    if (project.manifest.target.kind !== "windows") throw nativeError("WINDOWS_TARGET_REQUIRED");
    if (selection.expiresAt <= Date.now() || selection.fingerprint !== projectIdentity(project)) throw nativeError("REVIEW_EXPIRED");
    const actionReview = selection.actionReview;
    if (!actionReview || actionReview.id !== input.actionReviewId || actionReview.expiresAt <= Date.now()) throw nativeError("ACTION_REVIEW_EXPIRED");
    if (!selection.inspection || selection.inspection.id !== actionReview.inspectionId) throw nativeError("UIA_INSPECTION_STALE");
    if (selection.busy) throw nativeError("CAPTURE_BUSY");
    selection.busy = true;
    try {
      const { candidate, hwnd } = selection.reviewed;
      const { response } = await selection.helper.request("action", {
        candidate,
        hwnd,
        action: actionReview.action,
        target: actionReview.target
      });
      const result = uiaActionResultSchema.parse(response);
      selection.inspection = undefined;
      selection.actionReview = undefined;
      return { executed: true as const, action: result.action, transport: result.transport };
    } catch (error) {
      selection.inspection = undefined;
      selection.actionReview = undefined;
      throw error;
    } finally {
      selection.busy = false;
    }
  }

  async capture(project: LoadedProject) {
    const selection = this.selections.get(project.manifest.id);
    if (!selection?.reviewed) throw nativeError("REVIEW_REQUIRED");
    if (selection.expiresAt <= Date.now() || selection.fingerprint !== projectIdentity(project)) throw nativeError("REVIEW_EXPIRED");
    if (selection.busy) throw nativeError("CAPTURE_BUSY");
    selection.busy = true;
    try {
      const { candidate, hwnd } = selection.reviewed;
      const result = await selection.helper.request("capture", { candidate, hwnd });
      const frame = decodeNativeFrame(result.response, result.pixels);
      const { candidate: _candidate, ...expected } = selection.reviewed;
      if (fingerprint(frame.identity) !== fingerprint(expected)) throw nativeError("IDENTITY_MISMATCH");
      return frame;
    } catch (error) {
      selection.reviewed = undefined;
      throw error;
    } finally { selection.busy = false; }
  }

  async release(projectId: string) {
    const selection = this.selections.get(projectId);
    if (!selection) return;
    this.selections.delete(projectId); clearTimeout(selection.timer);
    await selection.helper.close();
  }

  async close() {
    this.closing = true;
    const results = await Promise.allSettled([...this.selections.keys()].map(id => this.release(id)));
    if (this.cleanupFailed || results.some(result => result.status === "rejected")) throw nativeError("HELPER_CLEANUP_FAILED");
  }
}

export function portableNativeSource(target: WindowsTargetManifest): string {
  return `windows:${target.selector.executable}/${target.selector.windowClass}`;
}
