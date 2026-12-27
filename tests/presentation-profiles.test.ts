import { describe, it, expect } from "vitest";
import { listPresentationProfiles, resolvePresentation } from "../src/shared/presentation-profiles.js";
import type { ShotManifest } from "../src/shared/types.js";
const shot: ShotManifest = { version: 1, id: "hero", name: "Hero", sceneId: "ready", viewport: { width: 1440, height: 900 }, frame: { kind: "viewport" }, composition: { width: 1600, height: 900, background: "#ffffff", padding: 24, radius: 0, shadow: false }, validation: {}, output: { filename: "hero.png", approvedDirectory: "docs/assets" } };
describe("versioned presentation defaults", () => {
  it("resolves to ordinary editable shots without inventing application states", () => {
    const resolved = resolvePresentation(shot, "docs-wide@1", { output: { filename: "hero.png", approvedDirectory: "docs/assets" }, composition: { padding: 12 } });
    expect(resolved.sceneId).toBe("ready"); expect(resolved.composition.width).toBe(1920); expect(resolved.composition.padding).toBe(12);
    expect(resolved.output).toEqual(shot.output); expect(shot.tags).toBeUndefined();
  });
  it("does not allow callers to mutate the versioned catalogue", () => {
    listPresentationProfiles()[0].composition.width = 100;
    expect(listPresentationProfiles()[0].composition.width).toBe(1600);
  });
  it("rejects unrecognized profile versions", () => { expect(() => resolvePresentation(shot, "docs-wide@99")).toThrow(); });
});
