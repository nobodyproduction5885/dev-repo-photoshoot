import type { SceneManifest, ShotStep, WebTargetManifest, Viewport } from "./types";

export interface RecordingPlan {
  projectId: string;
  sceneId: string;
  root: string;
  target: WebTargetManifest;
  viewport: Viewport;
  inspectionFingerprint: string;
  planFingerprint: string;
  fileRevision: string;
}

export interface RecordingStart {
  projectId: string;
  sceneId: string;
  viewport?: Viewport;
  trustConfirmed: boolean;
  inspectionFingerprint: string;
  planFingerprint: string;
  fileRevision: string;
}

export interface PreviewFrame {
  revision: number;
  image: string;
  route: string;
  width: number;
  height: number;
}

export type SelectorKind = "testId" | "role" | "label" | "attribute" | "css";
export interface SelectorCandidate {
  id: string;
  selector: string;
  kind: SelectorKind;
  confidence: "high" | "medium" | "low";
  warning?: string;
  count: number;
  actionable: boolean;
}

export interface ElementInspection {
  id: string;
  frameRevision: number;
  tag: string;
  sensitive: boolean;
  candidates: SelectorCandidate[];
}

export interface RecordedStep {
  id: string;
  step: ShotStep;
  selectorChoice?: SelectorCandidate;
  // Transient provenance, never written into a v1 manifest.
  pointBinding?: string;
}

export interface ShotCheckpoint {
  id: string;
  name: string;
  through: number;
  prefix: string;
  valid: boolean;
}

export interface ReplayFailure {
  stepIndex: number;
  action: string;
  selector?: string;
  route: string;
  timeoutMs: number;
  message: string;
  targetLogTail: string[];
  consoleErrorCount: number;
}

export interface RecordingSnapshot {
  id: string;
  projectId: string;
  scene: SceneManifest;
  viewport: Viewport;
  sequenceRevision: number;
  steps: RecordedStep[];
  checkpoints: ShotCheckpoint[];
  appliedThrough: number | null;
  frame?: PreviewFrame;
  previewNotice?: string;
  inspection?: ElementInspection;
  failure?: ReplayFailure;
  dirty: boolean;
  expiresAt: number;
}

export interface InteractionRequest {
  frameRevision: number;
  sequenceRevision: number;
  reviewed: boolean;
  step: ShotStep;
  inspectionId?: string;
  candidateId?: string;
  enableHover?: boolean;
}

export type SequenceEdit =
  | { kind: "insert"; index: number; step: ShotStep }
  | { kind: "replace"; index: number; step: ShotStep; frameRevision?: number }
  | { kind: "remove"; index: number }
  | { kind: "move"; index: number; to: number };

export interface RecordingFile {
  path: string;
  current: string | null;
  proposed: string;
}

export interface RecordingSavePreview {
  sequenceRevision: number;
  fileRevision: string;
  fingerprint: string;
  files: RecordingFile[];
}

export interface PackOptions {
  id: string;
  name: string;
  includeMobile: boolean;
}
