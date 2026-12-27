import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceRegistry } from "../src/server/workspace.js";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))); });
describe("single-authority workspace mutations", () => {
  it("retains registrations and selected state from concurrent clients", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "photoshoot-workspace-concurrency-")); roots.push(home);
    const paths = { home, workspaceFile: path.join(home, "workspace.json"), runsDirectory: path.join(home, "runs") };
    const workspace = new WorkspaceRegistry(paths);
    const projects = await Promise.all(["a", "b", "c"].map(async id => {
      const root = path.join(home, id); await fs.mkdir(path.join(root, ".photoshoot"), { recursive: true });
      await fs.writeFile(path.join(root, ".photoshoot/project.json"), JSON.stringify({ id })); return root;
    }));
    await Promise.all([...projects.map(root => workspace.register(root)), workspace.setSelected("b")]);
    const value = await workspace.read();
    expect(value.projects.sort()).toEqual(projects.sort()); expect(value.selectedProjectId).toBe("b");
    await Promise.all([workspace.unregister(projects[0]), workspace.register(projects[0])]);
    expect((await workspace.read()).projects).toHaveLength(3);
  });
  it("reports a failed request without losing the next valid write", async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "photoshoot-workspace-failure-")); roots.push(home);
    const workspace = new WorkspaceRegistry({ home, workspaceFile: path.join(home, "workspace.json"), runsDirectory: path.join(home, "runs") });
    await expect(workspace.register(path.join(home, "missing"))).rejects.toThrow(/No .photoshoot/);
    await workspace.setSelected("still-works"); expect((await workspace.read()).selectedProjectId).toBe("still-works");
  });
});
