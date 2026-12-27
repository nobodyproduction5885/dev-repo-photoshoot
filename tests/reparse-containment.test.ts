import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startTarget } from "../src/server/target-process";
import { inspectRepository } from "../src/server/repository-inspector";
import { applyProjectConfiguration, previewProjectConfiguration } from "../src/server/project-create";
import { runtimeFixture, type RuntimeFixture } from "./helpers/runtime-fixture";
let f: RuntimeFixture;
let outside: string;
beforeEach(async () => { f = await runtimeFixture(); outside = path.join(f.home, "outside"); await fs.mkdir(outside); });
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(f.home, { recursive: true, force: true }); });
async function link(destination: string, target = outside) { await fs.symlink(target, destination, process.platform === "win32" ? "junction" : "dir"); }
describe("real filesystem containment (Windows junctions on Windows)", () => {
  it("rejects an escaped target working directory before executing", async () => {
    await link(path.join(f.root, "safe-link"));
    f.project.manifest.target = { kind: "web", url: "http://127.0.0.1:${PHOTOSHOOT_PORT}", workingDirectory: "safe-link", healthTimeoutMs: 1000, startCommand: `${"${PHOTOSHOOT_NODE}"} -e "require('fs').writeFileSync('executed','bad')"` };
    await expect(startTarget(f.project)).rejects.toThrow(/escapes|outside|containment/i);
    await expect(fs.access(path.join(outside, "executed"))).rejects.toThrow();
  });
  it("rejects escaped approval directories without copying bytes", async () => {
    await link(path.join(f.root, "approved-link"));
    f.project.shots[0].output.approvedDirectory = "approved-link/new";
    await expect(f.runs.approve(f.project, f.report)).rejects.toThrow(/escapes|outside|containment/i);
    await expect(fs.access(path.join(outside, "new"))).rejects.toThrow();
  });
  it("rejects escaped run-artifact paths through a junction", async () => {
    const linked = path.join(f.report.artifacts.runDirectory, "safe-link"); await link(linked);
    await fs.writeFile(path.join(outside, "03-final.png"), "private");
    f.report.artifacts.final = path.join(linked, "03-final.png"); await f.runs.save(f.report);
    await expect(f.runs.artifactPath(f.report.id, "final")).rejects.toThrow(/escapes|outside|containment/i);
  });
  it("rejects run-directory creation through a junction", async () => {
    await link(path.join(f.paths.runsDirectory, "escaped-project"));
    await expect(f.runs.createRunDirectory("escaped-project", "shot", "take")).rejects.toThrow(/escapes|outside|containment/i);
    await expect(fs.access(path.join(outside, "shot"))).rejects.toThrow();
  });
  it("does not inspect a script reached through a repository junction", async () => {
    await fs.writeFile(path.join(outside, "server.mjs"), "const secretOutside = 'private'; const port = process.env.PORT;");
    await link(path.join(f.root, "safe-link"));
    await fs.writeFile(path.join(f.root, "package.json"), JSON.stringify({ scripts: { start: "node safe-link/server.mjs" } }));
    const result = await inspectRepository(f.root);
    expect(JSON.stringify(result)).not.toContain("secretOutside");
    expect(result.evidence.some(item => item.path === "safe-link/server.mjs")).toBe(false);
  });
  it("rejects metadata reads through a linked .photoshoot directory", async () => {
    const linkedRoot = path.join(f.home, "linked-repository"); await fs.mkdir(linkedRoot);
    await link(path.join(linkedRoot, ".photoshoot"), path.join(f.root, ".photoshoot"));
    await expect(f.projects.loadByRoot(linkedRoot)).rejects.toThrow(/escapes|outside|containment/i);
    await expect(previewProjectConfiguration({ root: linkedRoot, name: "Linked", url: "http://127.0.0.1:3000" })).rejects.toThrow(/escapes|outside|containment/i);
  });
  it("revalidates the staging directory before writing", async () => {
    const root = path.join(f.home, "staged-repository"); await fs.mkdir(root);
    const input = { root, name: "Stage", url: "http://127.0.0.1:3000" };
    const preview = await previewProjectConfiguration(input);
    const stage = path.join(root, ".photoshoot-stage-replaced"); await link(stage);
    vi.spyOn(fs, "mkdtemp").mockResolvedValueOnce(stage);
    await expect(applyProjectConfiguration(input, preview.revision)).rejects.toThrow(/escapes|outside|containment/i);
    expect(await fs.readdir(outside)).toEqual([]);
  });
  it("tests file-symlink output containment separately from junction support", async context => {
    const destination = path.join(f.root, "approved"); await fs.mkdir(destination);
    const secret = path.join(outside, "secret.png"); await fs.writeFile(secret, "private");
    try { await fs.symlink(secret, path.join(destination, f.project.shots[0].output.filename), "file"); }
    catch (error) {
      if (["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) { context.skip(true, `File symlink privilege unavailable: ${(error as NodeJS.ErrnoException).code}; directory junction tests remain required.`); return; }
      throw error;
    }
    f.project.shots[0].output.approvedDirectory = "approved";
    await expect(f.runs.approve(f.project, f.report)).rejects.toThrow(/escapes|outside|containment/i);
    expect(await fs.readFile(secret, "utf8")).toBe("private");
  });
});
