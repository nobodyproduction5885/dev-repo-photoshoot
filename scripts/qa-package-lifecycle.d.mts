/** Type contract for the colocated ESM package-QA lifecycle helpers. */
export type StudioIdentityClassification =
  | "matched" | "malformed" | "child-unavailable" | "unexpected-exit"
  | "pid-missing" | "pid-ambiguous" | "executable-path-missing"
  | "executable-mismatch" | "creation-time-missing" | "pid-reused" | "parent-mismatch";

export interface StudioProcessObservation {
  ProcessId: number | null;
  ParentProcessId: number | null;
  ExecutablePath: string | null;
  CreationDate: string | null;
}

export interface StudioIdentityInspection {
  passed: boolean;
  classification: StudioIdentityClassification;
  child: { pid: number | null; exitCode: number | null; signalCode: string | null };
  expectedExecutable: string | null;
  normalizedExpectedExecutable: string | null;
  observed: StudioProcessObservation | null;
  normalizedObservedExecutable: string | null;
  previous: StudioProcessObservation | null;
  matchingPidCount: number;
}

export function inspectStudioProcessIdentity(options?: {
  child?: { pid?: number; exitCode?: number | null; signalCode?: string | null } | null;
  executable?: string;
  rows?: import("./qa-owned-shutdown.mjs").ObservedWindowsProcess[];
  previous?: StudioProcessObservation | import("./qa-owned-shutdown.mjs").ObservedWindowsProcess | null;
}): StudioIdentityInspection;

export function withinQaDeadline<T>(
  label: string,
  operation: () => T | PromiseLike<T>,
  timeoutMs: number
): Promise<Awaited<T>>;

export function onceAsync<T>(
  operation: () => T | PromiseLike<T>
): () => Promise<Awaited<T>>;

export interface StudioCloseObservation {
  stage: string;
  atUtc: string;
  classification: string;
  reusedPreparationFailure: boolean;
  censusFailed: boolean;
  closeInvocations: number;
  closeOutcome: StudioCloseState["outcome"];
  processId: number | null;
  processExitObserved: boolean | null;
  processExitCode: number | null;
  signalCode: string | null;
  ownedBefore: number;
  remainingOwned: number | null;
  elapsedMs: number | null;
}

export interface StudioCloseState {
  child: { pid: number; exitCode: number | null; signalCode: string | null };
  owned: import("./qa-owned-shutdown.mjs").ObservedWindowsProcess[];
  prepareFailure: unknown;
  closeError: Error | null;
  invocations: number;
  startedAt: number | null;
  settledAt: number | null;
  outcome: "not-requested" | "pending" | "resolved" | "rejected";
  observations: StudioCloseObservation[];
  diagnosticWriteFailed: boolean;
}

export interface StudioCloseDiagnostic {
  invocations: number;
  startedAt: number | null;
  settledAt: number | null;
  outcome: StudioCloseState["outcome"];
  ownedBefore: number;
  preparationFailed: boolean;
  closeFailed: boolean;
  diagnosticWriteFailed: boolean;
  observations: StudioCloseObservation[];
}

export function createStudioCloseSession(options: {
  child: StudioCloseState["child"];
  prepare: () => Promise<import("./qa-owned-shutdown.mjs").ObservedWindowsProcess[]>;
  requestClose: () => Promise<unknown>;
  census: () => Promise<import("./qa-owned-shutdown.mjs").ObservedWindowsProcess[]>;
  writeDiagnostic: (diagnostic: StudioCloseDiagnostic) => Promise<unknown>;
  exitFailure?: () => unknown;
  now?: () => number;
}): {
  state: StudioCloseState;
  close(options?: { stage?: string; timeoutMs?: number }): Promise<StudioProcessExitProof>;
};

export interface StudioProcessExitProof {
  passed: true;
  processId: number;
  exitCode: 0;
  signalCode: null;
  ownedBefore: number;
  remainingOwned: 0;
  censusSamples: number;
  elapsedMs: number;
}

export function waitForStudioProcessExit(options: {
  child: { pid: number; exitCode: number | null; signalCode: string | null };
  owned: import("./qa-owned-shutdown.mjs").ObservedWindowsProcess[];
  census: () => Promise<import("./qa-owned-shutdown.mjs").ObservedWindowsProcess[]>;
  label?: string;
  timeoutMs?: number;
  pollMs?: number;
  closeFailure?: () => unknown;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<StudioProcessExitProof>;
