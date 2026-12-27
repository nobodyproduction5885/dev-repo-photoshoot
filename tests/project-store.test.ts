import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkspaceRegistry } from "../src/server/workspace";
import { ProjectStore } from "../src/server/project-store";
import { RunStore } from "../src/server/run-store";

describe.sequential("project store", () => {
  let home: string;
  let previousHome: string | undefined;
  let previousDisable: string | undefined;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "repo-photoshoot-store-"));
    previousHome = process.env.PHOTOSHOOT_HOME;
    previousDisable = process.env.PHOTOSHOOT_DISABLE_DEMO;
    process.env.PHOTOSHOOT_HOME = home;
    process.env.PHOTOSHOOT_DISABLE_DEMO = "1";
  });

  afterEach(async () => {
    if (previousHome === undefined) delete process.env.PHOTOSHOOT_HOME;
    else process.env.PHOTOSHOOT_HOME = previousHome;
    if (previousDisable === undefined) delete process.env.PHOTOSHOOT_DISABLE_DEMO;
    else process.env.PHOTOSHOOT_DISABLE_DEMO = previousDisable;
    await fs.rm(home, { recursive: true, force: true });
  });

  it("loads all demo scenes, shots, and packs", async () => {
    const root = path.resolve("examples/demo-repo");
    const workspace = new WorkspaceRegistry();
    await workspace.initialize();
    await workspace.register(root);
    const runs = new RunStore(workspace.paths);
    const store = new ProjectStore(workspace, runs);
    const project = await store.get("demo-dashboard");
    expect(project.scenes).toHaveLength(3);
    expect(project.shots).toHaveLength(3);
    expect(project.packs[0].shotIds).toHaveLength(3);
  });

  it("returns a never-run summary before any take", async () => {
    const workspace = new WorkspaceRegistry();
    await workspace.initialize();
    await workspace.register(path.resolve("examples/demo-repo"));
    const runs = new RunStore(workspace.paths);
    const store = new ProjectStore(workspace, runs);
    expect((await store.summaries())[0].status).toBe("never-run");
  });
});
