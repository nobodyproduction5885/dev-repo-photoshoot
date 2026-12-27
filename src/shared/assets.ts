import type { RunReport, ShotManifest } from "./types.js";
export interface RunProvenance {
  schemaVersion: 1;
  photoshootVersion: string;
  recipeFingerprint: string;
  finalSha256: string;
  width: number;
  height: number;
  presentationProfile?: string;
  sourceCommit?: string;
  captureMode: "runner" | "external-page";
}
declare module "./types.js" { interface RunReport { provenance?: RunProvenance; } }
export interface CaptureSet {
  schemaVersion: 1;
  id: string;
  projectId: string;
  packId: string;
  startedAt: string;
  finishedAt?: string;
  mode: "refresh" | "verify";
  configurationFingerprint: string;
  status: "running" | "passed" | "changed" | "failed";
  runIds: string[];
  error?: string;
  promotion?: { status: "partial" | "complete"; runIds: string[]; error?: string };
}
export interface PresentationProfile {
  id: string;
  version: 1;
  label: string;
  viewport: ShotManifest["viewport"];
  composition: ShotManifest["composition"];
}
