export interface ObservedWindowsProcess {
  ProcessId: number;
  ParentProcessId?: number;
  ExecutablePath?: string | null;
  CreationDate?: string | null;
}

export interface OwnedShutdownProof {
  passed: boolean;
  attempts: number;
  elapsedMs: number;
  remaining: ObservedWindowsProcess[];
  apiPortOpen: boolean;
}

export function outstandingOwnedProcesses(
  owned: ObservedWindowsProcess[],
  current: ObservedWindowsProcess[]
): ObservedWindowsProcess[];

export function waitForOwnedShutdown(options: {
  owned: ObservedWindowsProcess[];
  census: () => Promise<ObservedWindowsProcess[]>;
  isApiPortOpen: () => Promise<boolean>;
  timeoutMs?: number;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<OwnedShutdownProof>;
