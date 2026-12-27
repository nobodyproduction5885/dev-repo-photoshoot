import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServices } from "../../src/server/services";

describe.sequential("real Chromium capture", () => {
  let home: string;
  let projectRoot: string;
  let previousHome: string | undefined;
  let previousDisable: string | undefined;

  beforeAll(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "repo-photoshoot-integration-"));
    projectRoot = path.join(home, "integration-repo");
    await fs.cp(path.resolve("examples/demo-repo"), projectRoot, { recursive: true });

    const manifestFile = path.join(projectRoot, ".photoshoot", "project.json");
    const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
    manifest.id = "integration-dashboard";
    manifest.name = "Integration Dashboard";
    manifest.target.startCommand = `node "${path.resolve("scripts/demo-target.mjs")}" --port \${PHOTOSHOOT_PORT}`;
    await fs.writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);

    previousHome = process.env.PHOTOSHOOT_HOME;
    previousDisable = process.env.PHOTOSHOOT_DISABLE_DEMO;
    process.env.PHOTOSHOOT_HOME = path.join(home, "runtime");
    process.env.PHOTOSHOOT_DISABLE_DEMO = "1";
  });

  afterAll(async () => {
    if (previousHome === undefined) delete process.env.PHOTOSHOOT_HOME;
    else process.env.PHOTOSHOOT_HOME = previousHome;
    if (previousDisable === undefined) delete process.env.PHOTOSHOOT_DISABLE_DEMO;
    else process.env.PHOTOSHOOT_DISABLE_DEMO = previousDisable;
    await fs.rm(home, { recursive: true, force: true });
  });

  it("stages, captures, approves, and reproduces a shot", async () => {
    const services = await createServices();
    await services.workspace.register(projectRoot);

    const first = await services.capture.runShot("integration-dashboard", "dashboard-hero");
    expect(first.status).toBe("passed");
    expect(first.validation.passed).toBe(true);
    expect(first.comparison.baselineExists).toBe(false);

    const metadata = await sharp(first.artifacts.final).metadata();
    expect(metadata.width).toBe(1600);
    expect(metadata.height).toBe(900);

    const project = await services.projects.get("integration-dashboard");
    const approved = await services.runs.approve(project, first);
    expect(approved).toContain("dashboard-hero.png");

    const second = await services.capture.runShot("integration-dashboard", "dashboard-hero");
    expect(second.status).toBe("passed");
    expect(second.comparison.baselineExists).toBe(true);
    expect(second.comparison.changedRatio).toBe(0);
    expect(await fs.stat(second.artifacts.diff!)).toBeTruthy();
  }, 60000);
  it("captures every bundled shot and release pack, then detects and restores an intentional difference", async () => {
    const services = await createServices();
    await services.workspace.register(projectRoot);
    const project = await services.projects.get("integration-dashboard");
    for (const shot of project.shots) {
      const take = await services.capture.runShot(project.manifest.id, shot.id);
      expect(take.status).toBe("passed");
      await services.runs.approve(project, take);
    }
    const pack = await services.capture.runPack(project.manifest.id, "release");
    expect(pack).toHaveLength(project.packs.find(item => item.id === "release")!.shotIds.length);
    for (const take of pack) {
      expect(take.status).toBe("passed");
      expect(take.comparison.baselineExists).toBe(true);
      expect(take.comparison.changedRatio).toBe(0);
    }
    const shot = project.shots.find(item => item.id === "dashboard-hero")!;
    const original = structuredClone(shot);
    try {
      shot.composition.background = "#ff00ff";
      await services.projects.saveShot(project.manifest.id, shot);
      const changed = await services.capture.runShot(project.manifest.id, shot.id);
      expect(changed.comparison.baselineExists).toBe(true);
      expect(changed.status).toBe("changed");
      expect(changed.comparison.changedPixels).toBeGreaterThan(0);
      expect(changed.comparison.passed).toBe(false);
    } finally { await services.projects.saveShot(project.manifest.id, original); }
    const restored = await services.capture.runShot(project.manifest.id, shot.id);
    expect(restored.comparison.baselineExists).toBe(true);
    expect(restored.comparison.changedRatio).toBe(0);
    expect(restored.status).toBe("passed");
  }, 120000);

});
