export type ThemeMode = "light" | "dark" | "system";
export type ColorScheme = "light" | "dark";
export type ShotStatus = "ready" | "changed" | "failed" | "never-run";

export interface Viewport {
  width: number;
  height: number;
  deviceScaleFactor?: number;
}

export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FramePadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type FrameSpec =
  | {
      kind: "viewport";
    }
  | {
      kind: "normalized";
      rect: NormalizedRect;
      aspectRatio?: string;
    }
  | {
      kind: "anchor";
      selector: string;
      padding: FramePadding;
      aspectRatio?: string;
      fallback?: NormalizedRect;
    };

export type ShotStep =
  | { action: "goto"; path: string }
  | { action: "click"; selector: string }
  | { action: "clickPoint"; x: number; y: number; label?: string }
  | { action: "fill"; selector: string; value: string }
  | { action: "press"; selector?: string; key: string }
  | { action: "select"; selector: string; value: string }
  | { action: "hover"; selector: string }
  | { action: "scroll"; selector?: string; x?: number; y: number }
  | { action: "waitFor"; selector: string; state?: "attached" | "detached" | "visible" | "hidden"; timeoutMs?: number }
  | { action: "wait"; milliseconds: number };

export interface ValidationSpec {
  requiredText?: string[];
  forbiddenText?: string[];
  requiredSelectors?: string[];
  forbiddenSelectors?: string[];
  noHorizontalOverflow?: boolean;
  failOnConsoleError?: boolean;
  stableForMs?: number;
}

export interface CompositionSpec {
  width: number;
  height: number;
  background: string;
  padding: number;
  radius: number;
  shadow: boolean;
  browserFrame?: boolean;
  title?: string;
  subtitle?: string;
}

export interface SceneManifest {
  version: 1;
  id: string;
  name: string;
  description?: string;
  path: string;
  steps: ShotStep[];
  colorScheme?: ColorScheme;
  reducedMotion?: boolean;
  locale?: string;
  timezoneId?: string;
  hideSelectors?: string[];
  adapter?: {
    scene?: string;
    readyTimeoutMs?: number;
  };
}

export interface ShotManifest {
  version: 1;
  id: string;
  name: string;
  description?: string;
  sceneId: string;
  viewport: Viewport;
  frame: FrameSpec;
  composition: CompositionSpec;
  validation: ValidationSpec;
  output: {
    filename: string;
    approvedDirectory: string;
  };
  tags?: string[];
}

export interface PackManifest {
  version: 1;
  id: string;
  name: string;
  description?: string;
  shotIds: string[];
}

export interface WebTargetManifest {
  kind: "web";
  startCommand?: string;
  workingDirectory?: string;
  url: string;
  readyPath?: string;
  healthTimeoutMs?: number;
  shutdownGraceMs?: number;
  reuseExisting?: boolean;
  environment?: Record<string, string>;
  allowRemote?: boolean;
}

export interface WindowsTargetManifest {
  kind: "windows";
  selector: {
    executable: string;
    windowClass: string;
    title?: string;
  };
}

export type TargetManifest = WebTargetManifest | WindowsTargetManifest;

export interface ProjectManifest {
  version: 1;
  id: string;
  name: string;
  description?: string;
  repositoryRoot: string;
  target: TargetManifest;
  defaults?: {
    viewport?: Viewport;
    colorScheme?: ColorScheme;
    locale?: string;
    timezoneId?: string;
  };
}

export interface ProjectSummary {
  id: string;
  name: string;
  description?: string;
  root: string;
  shotCount: number;
  packCount: number;
  lastRunAt?: string;
  status: ShotStatus;
}

export interface LoadedProject {
  manifest: ProjectManifest;
  scenes: SceneManifest[];
  shots: ShotManifest[];
  packs: PackManifest[];
  root: string;
}

export interface ValidationResult {
  passed: boolean;
  checks: Array<{
    kind: string;
    label: string;
    passed: boolean;
    detail?: string;
  }>;
}

export interface ComparisonResult {
  baselineExists: boolean;
  changedPixels: number;
  totalPixels: number;
  changedRatio: number;
  threshold: number;
  passed: boolean;
  diffPath?: string;
}

export interface RunArtifactPaths {
  runDirectory: string;
  raw: string;
  framed: string;
  final: string;
  diff?: string;
  report: string;
}

export interface RunReport {
  id: string;
  projectId: string;
  shotId: string;
  shotName: string;
  sceneId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  status: "passed" | "changed" | "failed";
  commit?: string;
  url: string;
  viewport: Viewport;
  framePixels: { x: number; y: number; width: number; height: number };
  validation: ValidationResult;
  comparison: ComparisonResult;
  artifacts: RunArtifactPaths;
  error?: string;
}

export interface RunSummary {
  id: string;
  projectId: string;
  shotId: string;
  shotName: string;
  startedAt: string;
  status: "passed" | "changed" | "failed";
  changedRatio: number;
  finalUrl: string;
  baselineUrl?: string;
  diffUrl?: string;
  reportUrl: string;
}

export interface StudioSnapshot {
  projects: ProjectSummary[];
  selected?: LoadedProject;
  recentRuns: RunSummary[];
  settings: {
    workspaceFile: string;
    runsDirectory: string;
    apiTokenEnabled: boolean;
    version: string;
  };
}
