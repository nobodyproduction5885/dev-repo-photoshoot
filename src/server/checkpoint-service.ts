import type { CaptureEngine } from "./capture-engine.js";
import type { ProjectStore } from "./project-store.js";
import type { RunReport } from "../shared/types.js";
import { fingerprint } from "./fingerprint.js";
import { HttpError } from "./errors.js";

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const TTL = 15 * 60 * 1000;
interface Session {
  id: string; projectId: string; targetMode: "native-reviewed-window";
  binding: string; startedAt: string; expiresAt: number; sequence: number;
  busy: boolean; timer: NodeJS.Timeout;
}
export interface StartCheckpointSessionInput { sessionId: string; projectId: string; targetMode: "native-reviewed-window"; }
export interface CaptureCheckpointInput { checkpoint: string; shotId: string; }
export interface CheckpointResult {
  schemaVersion: 1; sessionId: string; projectId: string; checkpoint: string;
  sequence: number; targetMode: "native-reviewed-window"; report: RunReport;
}
function fail(message: string, status = 400, code = "INVALID_CHECKPOINT_INPUT"): never { throw new HttpError(message, status, code); }
function record(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("Checkpoint input must be an object.");
  if (Object.keys(value).some(key => !keys.includes(key))) fail("Checkpoint input contains unsupported fields.");
  return value as Record<string, unknown>;
}
function id(value: unknown, label: string): string {
  if (typeof value !== "string" || !ID.test(value)) fail(label + " must be 1-128 portable characters and start with an alphanumeric character.");
  return value;
}
/** Native test state is externally driven; this coordinator delegates every capture to the shared engine. */
export class CheckpointService {
  private readonly sessions = new Map<string, Session>();
  private readonly starting = new Set<string>();
  private closed = false;
  constructor(private readonly projects: ProjectStore, private readonly capture: CaptureEngine, private readonly now = () => Date.now()) {}
  isBusy() { return this.starting.size > 0 || [...this.sessions.values()].some(session => session.busy); }
  hasActiveSessions(): boolean { this.prune(); return this.starting.size > 0 || this.sessions.size > 0; }
  private prune() {
    for (const [key, session] of this.sessions) if (!session.busy && session.expiresAt <= this.now()) { clearTimeout(session.timer); this.sessions.delete(key); }
  }
  async start(value: unknown) {
    const a = record(value, ["sessionId", "projectId", "targetMode"]), sessionId = id(a.sessionId, "sessionId"), projectId = id(a.projectId, "projectId");
    if (a.targetMode !== "native-reviewed-window") fail("targetMode must be native-reviewed-window for this endpoint.");
    if (this.closed) fail("Authority is stopping.", 503, "AUTHORITY_STOPPING");
    this.prune();
    if (this.sessions.has(sessionId) || this.starting.has(sessionId)) fail("Checkpoint session already exists: " + sessionId + ".", 409, "CHECKPOINT_SESSION_EXISTS");
    if (this.sessions.size + this.starting.size >= 8) fail("Checkpoint session limit reached.", 429, "CHECKPOINT_SESSION_LIMIT");
    this.starting.add(sessionId);
    try {
      const project = await this.projects.get(projectId);
      if (project.manifest.target.kind !== "windows") fail("External native checkpoints require a registered Windows project.", 400, "WINDOWS_TARGET_REQUIRED");
      if (this.closed) fail("Authority is stopping.", 503, "AUTHORITY_STOPPING");
      const started = this.now(), timer = setTimeout(() => this.prune(), TTL); timer.unref();
      const session: Session = { id: sessionId, projectId, targetMode: "native-reviewed-window", binding: fingerprint({ root: project.root, target: project.manifest.target }), startedAt: new Date(started).toISOString(), expiresAt: started + TTL, sequence: 0, busy: false, timer };
      this.sessions.set(sessionId, session);
      return { schemaVersion: 1 as const, sessionId, projectId, targetMode: session.targetMode, startedAt: session.startedAt, expiresAt: new Date(session.expiresAt).toISOString() };
    } finally { this.starting.delete(sessionId); }
  }
  async captureCheckpoint(sessionIdValue: string, value: unknown): Promise<CheckpointResult> {
    const sessionId = id(sessionIdValue, "sessionId"), a = record(value, ["checkpoint", "shotId"]), checkpoint = id(a.checkpoint, "checkpoint"), shotId = id(a.shotId, "shotId");
    const session = this.sessions.get(sessionId);
    if (this.closed || !session) fail("Unknown or expired checkpoint session: " + sessionId + ".", 404, "CHECKPOINT_SESSION_NOT_FOUND");
    if (session.expiresAt <= this.now()) { this.prune(); fail("Checkpoint session expired.", 410, "CHECKPOINT_SESSION_EXPIRED"); }
    if (session.busy) fail("A checkpoint is already in progress for this session.", 409, "CHECKPOINT_BUSY");
    session.busy = true;
    try {
      const project = await this.projects.get(session.projectId);
      if (project.manifest.target.kind !== "windows" || fingerprint({ root: project.root, target: project.manifest.target }) !== session.binding) fail("Checkpoint project binding changed.", 409, "CHECKPOINT_PROJECT_CHANGED");
      if (!project.shots.some(shot => shot.id === shotId)) fail("Unknown checkpoint shot: " + shotId + ".", 404, "SHOT_NOT_FOUND");
      if (this.closed || session.expiresAt <= this.now()) fail("Checkpoint session expired before capture.", 410, "CHECKPOINT_SESSION_EXPIRED");
      const sequence = ++session.sequence; // reserve before awaiting; never reuse an uncertain attempt
      const report = await this.capture.runShot(session.projectId, shotId);
      return { schemaVersion: 1, sessionId, projectId: session.projectId, checkpoint, sequence, targetMode: session.targetMode, report };
    } finally { session.busy = false; this.prune(); }
  }
  stop(sessionIdValue: string) {
    const sessionId = id(sessionIdValue, "sessionId"), session = this.sessions.get(sessionId);
    if (!session) return { stopped: false, sessionId };
    if (session.busy) fail("Wait for the running checkpoint before releasing its session.", 409, "CHECKPOINT_BUSY");
    clearTimeout(session.timer); this.sessions.delete(sessionId);
    return { stopped: true, sessionId, projectId: session.projectId, checkpointsCaptured: session.sequence };
  }
  close(): void { this.closed = true; for (const session of this.sessions.values()) clearTimeout(session.timer); this.sessions.clear(); }
}
