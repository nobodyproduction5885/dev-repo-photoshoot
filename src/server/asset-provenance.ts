import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { fingerprint } from "./fingerprint.js";
import { APP_VERSION } from "../shared/version.js";
import type { LoadedProject, ShotManifest } from "../shared/types.js";
import type { RunProvenance } from "../shared/assets.js";

export function recipeFingerprint(project: LoadedProject, shot: ShotManifest): string {
  return fingerprint({ project: project.manifest, scene: project.scenes.find(s => s.id === shot.sceneId), shot });
}
export function configurationFingerprint(project: LoadedProject): string {
  return fingerprint({ project: project.manifest, scenes: project.scenes, shots: project.shots, packs: project.packs });
}
export async function imageIdentity(filename: string) {
  const bytes = await fs.readFile(filename);
  if (bytes.length > 64 * 1024 * 1024) throw new Error("Visual evidence exceeds the identity limit.");
  const meta = await sharp(bytes, { limitInputPixels: 32000000 }).metadata();
  if (!meta.width || !meta.height || meta.format !== "png") throw new Error("Expected bounded PNG evidence.");
  return { finalSha256: createHash("sha256").update(bytes).digest("hex"), width: meta.width, height: meta.height };
}
export async function makeProvenance(project: LoadedProject, shot: ShotManifest, final: string, sourceCommit?: string, captureMode: RunProvenance["captureMode"] = "runner"): Promise<RunProvenance> {
  return { schemaVersion: 1, photoshootVersion: APP_VERSION, recipeFingerprint: recipeFingerprint(project, shot), ...(await imageIdentity(final)), sourceCommit, captureMode,
    presentationProfile: shot.tags?.find(t => t.startsWith("presentation:"))?.slice("presentation:".length) };
}
