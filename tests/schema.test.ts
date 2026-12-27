import { describe, expect, it } from "vitest";
import {
  packManifestSchema,
  projectManifestSchema,
  sceneManifestSchema,
  shotManifestSchema
} from "../src/shared/schema";

const project = {
  version: 1,
  id: "demo-project",
  name: "Demo",
  repositoryRoot: ".",
  target: {
    kind: "web",
    url: "http://127.0.0.1:${PHOTOSHOOT_PORT}"
  }
};

const shot = {
  version: 1,
  id: "hero",
  name: "Hero",
  sceneId: "main",
  viewport: { width: 1440, height: 900 },
  frame: {
    kind: "normalized",
    rect: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 }
  },
  composition: {
    width: 1600,
    height: 900,
    background: "#111111",
    padding: 40,
    radius: 12,
    shadow: true
  },
  validation: {},
  output: {
    filename: "hero.png",
    approvedDirectory: "docs/assets"
  }
};

describe("manifest schemas", () => {
  it("accepts a valid project", () => {
    expect(projectManifestSchema.parse(project).id).toBe("demo-project");
  });

  it("rejects an unstable identifier", () => {
    expect(() => projectManifestSchema.parse({ ...project, id: "Demo Project" })).toThrow();
  });

  it("accepts a selector-driven scene recipe", () => {
    expect(sceneManifestSchema.parse({
      version: 1,
      id: "main",
      name: "Main",
      path: "/",
      steps: [{ action: "click", selector: "[data-ready]" }]
    }).steps).toHaveLength(1);
  });

  it("rejects normalized frames that leave the viewport", () => {
    expect(() => shotManifestSchema.parse({
      ...shot,
      frame: {
        kind: "normalized",
        rect: { x: 0.7, y: 0, width: 0.5, height: 1 }
      }
    })).toThrow();
  });

  it("rejects unsafe output filenames with directories", () => {
    expect(() => shotManifestSchema.parse({
      ...shot,
      output: { ...shot.output, filename: "../hero.png" }
    })).toThrow();
  });

  it("requires at least one shot in a pack", () => {
    expect(() => packManifestSchema.parse({
      version: 1,
      id: "release",
      name: "Release",
      shotIds: []
    })).toThrow();
  });

  it("bounds coordinate fallback steps", () => {
    expect(() => sceneManifestSchema.parse({
      version: 1,
      id: "main",
      name: "Main",
      path: "/",
      steps: [{ action: "clickPoint", x: 1.2, y: 0.2 }]
    })).toThrow();
  });
});
