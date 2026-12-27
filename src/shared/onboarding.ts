import type {
  LoadedProject,
  PackManifest,
  ProjectManifest,
  SceneManifest,
  ShotManifest
} from "./types.js";

export type LaunchFramework =
  | "vite"
  | "next"
  | "static-node"
  | "streamlit"
  | "django"
  | "node-script"
  | "custom";

export type LaunchConfidence = "high" | "medium" | "low";

export type RepositoryEvidenceKind =
  | "manifest"
  | "script"
  | "dependency"
  | "entrypoint"
  | "documentation"
  | "configuration"
  | "existing-config";

export interface RepositoryEvidence {
  path: string;
  kind: RepositoryEvidenceKind;
  detail: string;
}

export interface LaunchPlan {
  candidateId?: string;
  candidateFingerprint?: string;
  framework: LaunchFramework;
  workingDirectory: string;
  startCommand?: string;
  url: string;
  readyPath: string;
  initialPath: string;
  environment?: Record<string, string>;
}

export interface LaunchCandidate extends LaunchPlan {
  id: string;
  candidateFingerprint: string;
  name: string;
  confidence: LaunchConfidence;
  score: number;
  evidence: RepositoryEvidence[];
  warnings: string[];
}

export interface RepositoryInspection {
  root: string;
  repositoryName: string;
  packageManager?: "npm" | "pnpm" | "yarn" | "bun";
  existingConfiguration: boolean;
  candidates: LaunchCandidate[];
  evidence: RepositoryEvidence[];
  warnings: string[];
  fingerprint: string;
}

export interface OnboardingProjectDraft {
  root: string;
  name: string;
  id?: string;
  description?: string;
  plan: LaunchPlan;
}

export type ProjectFileStatus = "create" | "identical" | "conflict";

export interface ProjectConfigurationFilePreview {
  path: string;
  status: ProjectFileStatus;
  currentDigest?: string;
  currentValue?: unknown;
  nextDigest: string;
  value: unknown;
}

export interface ProjectConfigurationPreview {
  root: string;
  draft: OnboardingProjectDraft;
  inspection: RepositoryInspection;
  inspectionFingerprint: string;
  planFingerprint: string;
  revision: string;
  safeToApply: boolean;
  conflicts: string[];
  files: ProjectConfigurationFilePreview[];
  manifest: ProjectManifest;
  scenes: SceneManifest[];
  shots: ShotManifest[];
  packs: PackManifest[];
}

export interface OnboardingAuthorization {
  inspectionFingerprint: string;
  planFingerprint: string;
  trustConfirmed: boolean;
}

export interface ApplyOnboardingRequest extends OnboardingAuthorization {
  draft: OnboardingProjectDraft;
  expectedRevision: string;
  allowOverwrite?: boolean;
}

export interface TestLaunchRequest extends OnboardingAuthorization {
  draft: OnboardingProjectDraft;
}

export interface LaunchTestResult {
  passed: boolean;
  url?: string;
  readyUrl?: string;
  owned: boolean;
  cleanup: "stopped" | "not-owned" | "not-started";
  durationMs: number;
  logTail: string[];
  error?: string;
}

export interface ApplyOnboardingResult {
  project: LoadedProject;
  createdFiles: string[];
  unchangedFiles: string[];
}
