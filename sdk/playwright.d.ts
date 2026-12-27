import type { Page } from "playwright";
export interface PlaywrightCheckpointOptions { projectId: string; sessionId?: string; privacyAcknowledged: true; }
export interface PlaywrightCheckpointResult {
  schemaVersion: 1; sessionId: string; projectId: string; checkpoint: string; sequence: number;
  targetMode: "test-owned-page"; evidenceSource: "authorized-test-owned-page";
  outcome: "same" | "changed" | "unbaselined" | "failed";
  report: {
    id: string; projectId: string; shotId: string; status: "passed" | "changed" | "failed";
    comparison: { baselineExists: boolean; changedPixels: number; changedRatio: number; passed: boolean };
    artifacts: { raw: string; framed: string; final: string; report: string; diff?: string };
    error?: string;
  };
}
export interface PlaywrightCheckpointSession { readonly sessionId: string; capture(checkpoint: string, shotId: string): Promise<PlaywrightCheckpointResult>; close(): Promise<void>; }
export declare function createPlaywrightCheckpointSession(page: Page, options: PlaywrightCheckpointOptions): Promise<PlaywrightCheckpointSession>;
