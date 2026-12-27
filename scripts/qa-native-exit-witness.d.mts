import type { ChildProcess } from "node:child_process";

export interface NativeStudioIdentity {
  ProcessId: number;
  ParentProcessId: number;
  ExecutablePath: string;
  CreationDate: string;
}

export interface NativeWitnessEvidence {
  mechanism: "windows-process-handle";
  monitorPid: number | null;
  evidencePath: string | null;
  ready: {
    processId: number; parentProcessId: number; executable: string;
    creationDate: string; creationFileTime: string; accessMask: number; alive: true;
  } | null;
  exit: { processId: number; creationFileTime: string; exitCode: number; signaled: true } | null;
  monitorExit: { exitCode: number | null; signalCode: string | null } | null;
  failureCode: string | null;
}

export interface NativeWitnessFailure extends Error {
  code: string;
  witnessEvidence: NativeWitnessEvidence;
}

export function acquireNativeStudioWitness(options: {
  identity: NativeStudioIdentity;
  powershell: string;
  evidencePath: string;
  timeoutMs?: number;
  spawnMonitor?: (command: string, args: string[], options: {
    windowsHide: true; shell: false; stdio: ["pipe", "pipe", "ignore"];
  }) => ChildProcess;
}): Promise<{
  child: { pid: number; exitCode: number | null; signalCode: null };
  evidence: NativeWitnessEvidence;
  failure: () => NativeWitnessFailure | undefined;
}>;
