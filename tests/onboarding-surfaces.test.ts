import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import type { RepositoryInspection } from "../src/shared/onboarding";
import { stopTestAuthority } from "./helpers/authority-cleanup.js";

const temporaryRoots: string[] = [];
const authorityHomes: string[] = [];
async function temporaryDirectory(prefix: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix)); temporaryRoots.push(root); return root;
}
async function authorityEnvironment(prefix: string) {
  const home = await temporaryDirectory(prefix); authorityHomes.push(home);
  return { ...process.env, PHOTOSHOOT_HOME: home, PHOTOSHOOT_RUNS_DIR: path.join(home, "runs"), PHOTOSHOOT_DISABLE_DEMO: "1" };
}
async function cliOnboardingFixture() {
  const root = await temporaryDirectory("repo-photoshoot-cli-onboard-"), environment = await authorityEnvironment("repo-photoshoot-cli-onboard-home-");
  const output = path.join(await temporaryDirectory("repo-photoshoot-cli-output-"), "preview.json");
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ name: "cli-guided-app" }), "utf8");
  await fs.writeFile(path.join(root, "server.mjs"), `
    import http from "node:http";
    const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
    const server = http.createServer((_request, response) => { response.writeHead(200); response.end("ok"); });
    server.listen(port, "127.0.0.1");
  `, "utf8");
  const run = (args: string[]) => {
    const started = Date.now();
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], { cwd: process.cwd(), encoding: "utf8", env: environment, timeout: 20_000, windowsHide: true });
    const durationMs = Date.now() - started;
    if (durationMs >= 5_000) console.warn(`[onboarding-cli] slow step ${durationMs}ms: ${args.join(" ")}`);
    if (result.error) throw new Error(`CLI step did not complete in ${durationMs}ms: ${args.join(" ")}: ${result.error.message}`);
    return result;
  };
  const preview = async () => {
    const result = run(["onboard", root, "--name", "CLI Guided App", "--command", "${PHOTOSHOOT_NODE} server.mjs --port ${PHOTOSHOOT_PORT}", "--url", "http://127.0.0.1:${PHOTOSHOOT_PORT}", "--output", output]);
    expect(result.status, result.stderr).toBe(0);
    const value = JSON.parse(await fs.readFile(output, "utf8")) as { planFingerprint: string; files: unknown[] };
    expect(value.files).toHaveLength(4); return value;
  };
  return { root, output, run, preview };
}
afterEach(async () => {
  // The CLI is now a client: its exit must not own or kill the shared service.
  // Stop only the test-created authorities explicitly before deleting their homes.
  const results = await Promise.allSettled(authorityHomes.splice(0).map(stopTestAuthority));
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failures.length) { temporaryRoots.splice(0); throw new AggregateError(failures.map(item => item.reason), "Test authority cleanup failed; temporary evidence was retained."); }
  await Promise.all(temporaryRoots.splice(0).map(root => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
}, 20000);

describe("guided onboarding surfaces", () => {
  it("exposes inspection and reviewed launch controls in the Studio", async () => {
    const [dialog, api, styles] = await Promise.all([fs.readFile("src/components/CreateProjectDialog.tsx", "utf8"), fs.readFile("src/api.ts", "utf8"), fs.readFile("src/onboarding.css", "utf8")]);
    for (const label of ["Inspect repository", "Review exact plan", "Test launch & cleanup", "Create reviewed project", "Editing any field invalidates the previous review."]) expect(dialog).toContain(label);
    expect(api).toContain("inspectRepository(root: string)");
    expect(api).toContain("previewOnboarding(draft: OnboardingProjectDraft)");
    expect(api).toContain("testOnboardingLaunch(input: TestLaunchRequest)");
    expect(styles).toContain(".onboarding-trust");
  });
  it("runs repository inspection through the CLI without creating configuration", async () => {
    const root = await temporaryDirectory("repo-photoshoot-cli-inspect-"), environment = await authorityEnvironment("repo-photoshoot-cli-home-");
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ name: "cli-inspected-app", scripts: { dev: "vite" }, devDependencies: { vite: "7" } }), "utf8");
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "inspect", root], { cwd: process.cwd(), encoding: "utf8", env: environment, timeout: 20000, windowsHide: true });
    expect(result.status, result.stderr).toBe(0);
    const inspection = JSON.parse(result.stdout) as RepositoryInspection;
    expect(inspection.repositoryName).toBe("cli-inspected-app"); expect(inspection.candidates[0].framework).toBe("vite");
    await expect(fs.access(path.join(root, ".photoshoot"))).rejects.toThrow();
  });
  it("requires separate and matching confirmation for preview-driven CLI onboarding", async () => {
    const { root, output, run, preview } = await cliOnboardingFixture(), reviewed = await preview();
    const combined = run(["onboard", output, "--test", "--apply", "--confirm", reviewed.planFingerprint]);
    expect(combined.status).toBe(2); expect(combined.stderr).toMatch(/separate operations/i);
    const wrong = run(["onboard", output, "--test", "--confirm", "0".repeat(64)]);
    expect(wrong.status).toBe(2); expect(wrong.stderr).toMatch(/does not match/i);
    await expect(fs.access(path.join(root, ".photoshoot"))).rejects.toThrow();
  }, 30000);
  it("launch-tests and applies the same confirmed CLI preview as separate operations", async () => {
    const { root, output, run, preview } = await cliOnboardingFixture(), reviewed = await preview();
    const tested = run(["onboard", output, "--test", "--confirm", reviewed.planFingerprint]);
    expect(tested.status, tested.stderr).toBe(0); expect(JSON.parse(tested.stdout)).toMatchObject({ launchTest: { passed: true, cleanup: "stopped" } });
    await expect(fs.access(path.join(root, ".photoshoot"))).rejects.toThrow();
    const applied = run(["onboard", output, "--apply", "--confirm", reviewed.planFingerprint]);
    expect(applied.status, applied.stderr).toBe(0); expect(JSON.parse(applied.stdout)).toMatchObject({ result: { project: { manifest: { id: "cli-guided-app" } } } });
    await expect(fs.access(path.join(root, ".photoshoot", "project.json"))).resolves.toBeUndefined();
  }, 30000);
  it("advertises separate inspect, preview, launch-test, and apply MCP tools", async () => {
    const environment = await authorityEnvironment("repo-photoshoot-mcp-onboarding-");
    const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/mcp.ts"], { cwd: process.cwd(), encoding: "utf8", input: `${request}\n`, env: environment, timeout: 20000, windowsHide: true });
    expect(result.status, result.stderr).toBe(0);
    const response = JSON.parse(result.stdout.trim()) as { result: { tools: Array<{ name: string; description: string; inputSchema?: { additionalProperties?: boolean } }> } };
    expect(response.result.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(["photoshoot_inspect_repository", "photoshoot_preview_onboarding", "photoshoot_test_onboarding_launch", "photoshoot_apply_onboarding"]));
    const apply = response.result.tools.find(tool => tool.name === "photoshoot_apply_onboarding");
    expect(apply?.description).toMatch(/explicitly confirmed/i); expect(apply?.description).toMatch(/does not approve screenshots/i);
    for (const tool of response.result.tools.filter(item => item.name.includes("onboarding") || item.name.includes("inspect_repository"))) expect(tool.inputSchema?.additionalProperties).toBe(false);
  });
});
