import type { PresentationProfile } from "./assets.js";
import type { ShotManifest } from "./types.js";
import { shotManifestSchema } from "./schema.js";

const profile = (id: string, label: string, width: number, height: number, padding: number): PresentationProfile => ({
  id, version: 1, label, viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
  composition: { width, height, background: "#0b0e12", padding, radius: 16, shadow: true, browserFrame: false }
});
/** Versioned defaults, not another composer. Saved shots contain resolved values. */
const profiles: readonly PresentationProfile[] = [
  profile("readme-hero@1", "README hero", 1600, 900, 48),
  profile("docs-standard@1", "Documentation", 1440, 1000, 32),
  profile("docs-wide@1", "Wide documentation", 1920, 1080, 40),
  profile("release-feature@1", "Release feature", 1600, 1000, 48),
  profile("social-og@1", "Social / Open Graph", 1200, 630, 32),
  profile("portfolio@1", "Portfolio case study", 1920, 1200, 64)
];
export function listPresentationProfiles(): PresentationProfile[] { return structuredClone(profiles) as PresentationProfile[]; }
export function resolvePresentation(shot: ShotManifest, profileId: string, overrides: Record<string, unknown> = {}): ShotManifest {
  const selected = profiles.find(p => p.id === profileId);
  if (!selected) throw new Error("Unknown presentation profile/version.");
  const composition = overrides.composition;
  if (composition !== undefined && (!composition || typeof composition !== "object" || Array.isArray(composition))) throw new Error("Composition overrides must be an object.");
  const resolved = shotManifestSchema.parse({
    ...structuredClone(shot), viewport: selected.viewport,
    ...overrides,
    // A preset does not invent application state or change the reviewed shot ID.
    id: shot.id, sceneId: shot.sceneId,
    composition: { ...shot.composition, ...selected.composition, ...(composition ?? {}) },
    tags: [...(shot.tags ?? []).filter(t => !t.startsWith("presentation:")), "presentation:" + selected.id]
  });
  return resolved as ShotManifest;
}
