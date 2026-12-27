import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { writeApprovedRun } from "../src/server/approval-write.js";
import { recipeFingerprint } from "../src/server/asset-provenance.js";
import type { LoadedProject, RunReport } from "../src/shared/types.js";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "photoshoot-approval-")); roots.push(root);
  const project = { root, manifest: { id: "p" }, scenes: [{ id: "scene" }], shots: [{ id: "shot", sceneId: "scene", output: { approvedDirectory: "docs/assets", filename: "same.png" } }], packs: [] } as unknown as LoadedProject;
  const source = path.join(root, "final.png"), bytes = Buffer.from("exact-reviewed-bytes"); await fs.writeFile(source, bytes);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const report = { id: "r", projectId: "p", shotId: "shot", status: "passed", provenance: { schemaVersion: 1, photoshootVersion: "0.3.0", recipeFingerprint: recipeFingerprint(project, project.shots[0]), finalSha256: hash, width: 1, height: 1, captureMode: "runner" } } as unknown as RunReport;
  return { root, project, report, source, hash };
}
describe("single approval writer provenance", () => {
  it("persists current provenance and capture-set identity at the stable filename", async () => {
    const f = await fixture(); const output = await writeApprovedRun(f.project, f.report, f.source, { finalSha256: f.hash, baselineSha256: null, captureSetId: "set" });
    expect(output).toBe(path.join(f.root, "docs/assets/same.png"));
    const metadata = JSON.parse(await fs.readFile(path.join(f.root, ".photoshoot/approved/shot.json"), "utf8"));
    expect(metadata).toMatchObject({ runId: "r", captureSetId: "set", provenance: { finalSha256: f.hash } });
  });
  it("refuses tampered final bytes before mutating a baseline", async () => {
    const f = await fixture(); await fs.writeFile(f.source, "other");
    await expect(writeApprovedRun(f.project, f.report, f.source)).rejects.toThrow(/image or recipe changed/);
    await expect(fs.stat(path.join(f.root, "docs/assets/same.png"))).rejects.toThrow();
  });
  it("refuses a changed recipe or changed reviewed baseline", async () => {
    const f = await fixture();
    f.project.shots[0].name = "new";
    await expect(writeApprovedRun(f.project, f.report, f.source)).rejects.toThrow(/recipe changed/);
    delete (f.project.shots[0] as Partial<typeof f.project.shots[0]>).name;
    await fs.mkdir(path.join(f.root, "docs/assets"), { recursive: true }); await fs.writeFile(path.join(f.root, "docs/assets/same.png"), "another-approved-image");
    await expect(writeApprovedRun(f.project, f.report, f.source, { baselineSha256: null })).rejects.toThrow(/baseline changed/);
    expect(await fs.readFile(path.join(f.root, "docs/assets/same.png"), "utf8")).toBe("another-approved-image");
  });
});
