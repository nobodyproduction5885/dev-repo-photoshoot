import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
const require = createRequire(import.meta.url);
const { stagePortableRuntime } = require("../electron/portable-runtime.cjs") as { stagePortableRuntime(options: { sourceDirectory: string; home: string }): Promise<{ directory: string; runtimeId: string }> };
const roots: string[] = [];
async function distribution() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "photoshoot-portable-runtime-test-")); roots.push(root);
  const sourceDirectory = path.join(root, "source"), home = path.join(root, "home");
  await fs.mkdir(path.join(sourceDirectory, "resources"), { recursive: true });
  await fs.writeFile(path.join(sourceDirectory, "Repo Photoshoot.exe"), "synthetic, never executed");
  await fs.writeFile(path.join(sourceDirectory, "resources/app.asar"), "synthetic archive");
  return { sourceDirectory, home };
}
afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))); });
describe("durable portable authority runtime", () => {
  it("copies once by exact file identity and survives removal of the launcher extraction", async () => {
    const input = await distribution();
    const first = await stagePortableRuntime(input), second = await stagePortableRuntime(input);
    expect(second).toEqual(first);
    await fs.rm(input.sourceDirectory, { recursive: true, force: true });
    expect(await fs.readFile(path.join(first.directory, "resources/app.asar"), "utf8")).toBe("synthetic archive");
  });
  it.each(["changed-image", "missing-receipt"])("refuses %s in an existing cache without repairing it", async damage => {
    const input = await distribution(), staged = await stagePortableRuntime(input);
    if (damage === "changed-image") await fs.writeFile(path.join(staged.directory, "resources/app.asar"), "changed bytes");
    else await fs.unlink(path.join(staged.directory, ".photoshoot-runtime-receipt.json"));
    await expect(stagePortableRuntime(input)).rejects.toThrow(/Cached portable runtime verification failed/);
    if (damage === "missing-receipt") await expect(fs.stat(path.join(staged.directory, ".photoshoot-runtime-receipt.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("keeps concurrent staging requests on the same immutable runtime identity", async () => {
    const input = await distribution();
    const [a, b] = await Promise.all([stagePortableRuntime(input), stagePortableRuntime(input)]);
    expect(a).toEqual(b);
    expect((await fs.readdir(path.join(input.home, "portable-runtimes"))).filter(name => name.startsWith(".staging-"))).toEqual([]);
  });
  it("refuses a runtime home inside the distribution", async () => {
    const input = await distribution();
    await expect(stagePortableRuntime({ ...input, home: path.join(input.sourceDirectory, "home") })).rejects.toThrow(/outside the portable distribution/);
  });
});
