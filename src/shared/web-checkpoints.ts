import { z } from "zod";
import type { FrameSpec, Viewport } from "./types.js";

export const MAX_CHECKPOINT_BYTES = 12 * 1024 * 1024;
export const MAX_CHECKPOINT_PIXELS = 32 * 1024 * 1024;
const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const dimension = z.number().int().min(1).max(8192);
const rect = z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().positive().max(16384), height: z.number().positive().max(16384) }).strict();
export const webCheckpointSchemas = {
  "checkpoints.web.start": z.object({ sessionId: id, projectId: id, privacyAcknowledged: z.literal(true) }).strict(),
  "checkpoints.web.prepare": z.object({ sessionId: id, checkpoint: id, shotId: id }).strict(),
  "checkpoints.web.capture": z.object({
    sessionId: id, preparationId: z.string().uuid(), recipeFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    sourceOrigin: z.string().max(2048), pngBase64: z.string().min(12).max(Math.ceil(MAX_CHECKPOINT_BYTES / 3) * 4),
    viewport: z.object({ width: dimension, height: dimension }).strict(),
    context: z.object({ deviceScaleFactor: z.number().positive().max(8), locale: z.string().min(1).max(128), timezoneId: z.string().min(1).max(128), colorScheme: z.enum(["light", "dark"]), reducedMotion: z.boolean() }).strict(),
    checks: z.array(z.object({ id: z.string().min(1).max(64), passed: z.boolean() }).strict()).max(256),
    anchor: rect.nullable().optional()
  }).strict(),
  "checkpoints.web.stop": z.object({ sessionId: id }).strict()
} as const;
export type WebCheckpointOperation = keyof typeof webCheckpointSchemas;
export type WebCheckpointFrame = z.infer<typeof webCheckpointSchemas["checkpoints.web.capture"]>;
export interface PageCheck {
  id: string;
  kind: "requiredText" | "forbiddenText" | "requiredSelector" | "forbiddenSelector" | "horizontalOverflow" | "console";
  value?: string;
}
export interface PageCheckpointPlan {
  schemaVersion: 1;
  evidenceSource: "authorized-test-owned-page";
  sessionId: string;
  projectId: string;
  checkpoint: string;
  shotId: string;
  preparationId: string;
  expiresAt: string;
  recipeFingerprint: string;
  sourceOrigin: string;
  viewport: Viewport;
  frame: FrameSpec;
  stableForMs: number;
  maskSelectors: string[];
  checks: PageCheck[];
  expectedContext: { locale?: string; timezoneId?: string; colorScheme?: "light" | "dark"; reducedMotion?: boolean; deviceScaleFactor?: number };
}
